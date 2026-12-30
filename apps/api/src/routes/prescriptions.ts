/**
 * Digital prescriptions. The doctor writes on an on-screen pad that looks like
 * the clinic letterhead; signing it saves it to the patient's file, sends the
 * patient a WhatsApp link and (optionally) prints it at reception.
 */
import { COMMON_MEDICINES, COMMON_PHRASES, ORDERABLE, isDate, istNow, type Department, type PhraseField } from "@dsp/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { newId, randomToken } from "../lib/crypto";
import { auditStmt, getSettings, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { getAppointment, tokenLabel, type AppointmentView } from "../services/booking";
import { accessFor, assertPatientAccess, getProfile, padFor } from "../services/doctors";
import { maybeSendPrescriptions, rxSendState, sendVisitPrescriptions } from "../services/rxsend";
import { scheduleVisitFollowups } from "../services/notifications";

export const prescriptionRoutes = new Hono<AppEnv>();

const TEST_DEPTS = ORDERABLE.filter((d) => d !== "pharmacy") as [Department, ...Department[]];
const s = (n: number) => z.string().max(n).default("");

export const rxSchema = z.object({
  complaints: s(2000),
  history: s(2000),
  examination: s(2000),
  vitals: z.record(z.string(), z.string().max(30)).default({}),
  diagnosis: s(1000),
  medicines: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        dose: s(40),
        timing: s(60),
        duration: s(40),
        instructions: s(200),
        itemId: z.string().max(40).optional(), // pharmacy item, when picked from the stock list
      }),
    )
    .max(30)
    .default([]),
  investigations: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(160),
        department: z.enum(TEST_DEPTS).nullable().default(null),
        testId: z.string().max(60).optional(), // from the test list
        side: z.enum(["Rt", "Lt", "Both"]).optional(),
      }),
    )
    .max(30)
    .default([]),
  medicationHistory: s(2000),
  allergies: s(500),
  personalHistory: s(1000),
  advice: s(2000),
  followupDate: z.string().refine(isDate).nullable().default(null),
  pharmacy: z.boolean().default(true),
});
export type RxData = z.infer<typeof rxSchema>;

type RxRow = { id: string; number: string | null; appointment_id: string; patient_id: string; doctor_id: string; data: string; status: string; version: number; share_token: string; created_at: string; updated_at: string; signed_at: string | null; wa_mode?: string; wa_sent_version?: number; edited_by?: string | null; edited_at?: string | null };

function fy(date: string) {
  const y = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

/** Plain-text version kept in the visit record (timeline, search, old screens). */
export function rxText(d: RxData) {
  return d.medicines.map((m, i) => `${i + 1}. ${m.name}${m.dose ? ` ${m.dose}` : ""}${m.timing ? `, ${m.timing}` : ""}${m.duration ? ` × ${m.duration}` : ""}${m.instructions ? ` (${m.instructions})` : ""}`).join("\n");
}

const latestVitals = (db: D1Database, patientId: string) =>
  db
    .prepare("SELECT bp_systolic, bp_diastolic, pulse, spo2, temperature_f, weight_kg, height_cm, sugar_mgdl FROM vitals WHERE patient_id = ? AND recorded_at >= ? ORDER BY recorded_at DESC LIMIT 1")
    .bind(patientId, new Date(Date.now() - 12 * 3600_000).toISOString())
    .first<Record<string, number | null>>();

function vitalsSnapshot(v: Record<string, number | null> | null): Record<string, string> {
  if (!v) return {};
  const out: Record<string, string> = {};
  if (v.bp_systolic != null) out.BP = `${v.bp_systolic}/${v.bp_diastolic ?? "–"}`;
  if (v.pulse != null) out.Pulse = String(v.pulse);
  if (v.spo2 != null) out.SpO2 = `${v.spo2}%`;
  if (v.temperature_f != null) out.Temp = `${v.temperature_f}°F`;
  if (v.weight_kg != null) out.Wt = `${v.weight_kg} kg`;
  if (v.height_cm != null) out.Ht = `${v.height_cm} cm`;
  if (v.weight_kg != null && v.height_cm) out.BMI = (v.weight_kg / (v.height_cm / 100) ** 2).toFixed(1);
  if (v.sugar_mgdl != null) out.Sugar = `${v.sugar_mgdl}`;
  return out;
}

/**
 * Height is measured once in a while, not every visit. When today's vitals have a weight but no
 * height, use the last height on record so the pad can still show BMI.
 */
async function withKnownHeight(db: D1Database, patientId: string, v: Record<string, string>) {
  if (v.Ht || !v.Wt) return v;
  const last = await db.prepare("SELECT height_cm FROM vitals WHERE patient_id = ? AND height_cm IS NOT NULL ORDER BY recorded_at DESC LIMIT 1").bind(patientId).first<{ height_cm: number }>();
  const wt = parseFloat(v.Wt);
  if (!last?.height_cm || !(wt > 0)) return v;
  return { ...v, Ht: `${last.height_cm} cm`, BMI: (wt / (last.height_cm / 100) ** 2).toFixed(1) };
}

/** Everything needed to draw the pad: letterhead, patient line, the prescription. */
export async function rxDocument(db: D1Database, rx: RxRow, appt: AppointmentView, siteUrl: string) {
  const { clinic } = await getSettings(db, ["clinic"]);
  const pad = await db.prepare("SELECT value FROM settings WHERE key = 'rx_pad'").first<{ value: string }>();
  const doctor = await db.prepare("SELECT name FROM users WHERE id = ?").bind(rx.doctor_id).first<{ name: string }>();
  const profile = await getProfile(db, rx.doctor_id);
  const editor = rx.edited_by && rx.edited_by !== rx.doctor_id ? await db.prepare("SELECT name FROM users WHERE id = ?").bind(rx.edited_by).first<{ name: string }>() : null;
  return {
    id: rx.id,
    number: rx.number,
    status: rx.status,
    version: rx.version,
    signedAt: rx.signed_at,
    editedByName: editor?.name ?? null,
    editedAt: editor ? rx.edited_at ?? null : null,
    updatedAt: rx.updated_at,
    data: JSON.parse(rx.data) as RxData,
    pad: padFor(pad ? JSON.parse(pad.value) : {}, doctor?.name ?? "", profile),
    doctorId: rx.doctor_id,
    appointmentId: rx.appointment_id,
    speciality: profile?.speciality_en ?? "",
    waMode: rx.wa_mode ?? "auto",
    sentVersion: rx.wa_sent_version ?? 0,
    clinic: { nameEn: clinic.nameEn, nameHi: clinic.nameHi, addressEn: clinic.addressEn, appointmentPhone: clinic.appointmentPhone, doctorPhone: profile && !profile.is_primary ? undefined : clinic.doctorPhone },
    doctorName: doctor?.name ?? "",
    patient: { name: appt.patient_name, uid: appt.patient_uid, age: appt.patient_age, gender: appt.patient_gender, phone: appt.patient_phone as string | null | undefined },
    visit: { date: appt.date, token: tokenLabel(appt), service: appt.service_name_en },
    // The "scan to book" QR on the pad opens the website's booking page.
    bookUrl: `${siteUrl.replace(/\/$/, "")}/book?service=consultation`,
  };
}

async function loadRxForVisit(db: D1Database, apptId: string, doctorId: string) {
  return db.prepare("SELECT * FROM prescriptions WHERE appointment_id = ? AND doctor_id = ?").bind(apptId, doctorId).first<RxRow>();
}

/** Doctors and the admin can correct any prescription; staff never. */
export const canEditAnyRx = (c: Context<AppEnv>) => ["admin", "doctor"].includes(c.get("user").role) && can(c, "records.clinical");

/**
 * Whose prescription a new one is: the doctor themself, or (for the admin,
 * who is not a doctor) the doctor chosen with `?as=<doctorId>`.
 */
async function writerFor(c: Context<AppEnv>) {
  const me = c.get("user");
  const as = c.req.query("as");
  if (!as || as === me.id) return me.id;
  if (me.role !== "admin") throw new ApiError(403, "Only the admin can write a prescription for another doctor");
  const d = await c.env.DB.prepare("SELECT 1 FROM doctor_profiles p JOIN users u ON u.id = p.user_id WHERE p.user_id = ? AND u.active = 1").bind(as).first();
  if (!d) throw new ApiError(422, "Choose an active doctor");
  return as;
}

/**
 * The prescription a request works on: `?rx=<id>` opens a specific one
 * (possibly another doctor's, for doctors and the admin); otherwise the
 * current user's own prescription for the visit.
 */
async function rxForRequest(c: Context<AppEnv>, appt: AppointmentView) {
  const db = c.env.DB;
  const me = c.get("user");
  const id = c.req.query("rx");
  if (!id) return loadRxForVisit(db, appt.id, await writerFor(c));
  const rx = await db.prepare("SELECT * FROM prescriptions WHERE id = ? AND appointment_id = ?").bind(id, appt.id).first<RxRow>();
  if (!rx) throw new ApiError(404, "Prescription not found");
  if (rx.doctor_id !== me.id) {
    if (!canEditAnyRx(c)) throw new ApiError(403, "Only doctors and the admin can change another doctor's prescription");
    const access = await accessFor(c);
    if (access.hide.includes("history")) throw new ApiError(403, "Other doctors' prescriptions are hidden for your account");
  }
  return rx;
}

/** Earlier signed prescriptions for the side panel. Doctors who may not see others' work only get their own. */
async function historyFor(db: D1Database, patientId: string, exceptAppt: string, onlyDoctor: string | null) {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.number, r.signed_at, r.appointment_id, r.doctor_id, r.data, u.name AS doctor_name, a.date FROM prescriptions r
       JOIN users u ON u.id = r.doctor_id JOIN appointments a ON a.id = r.appointment_id
       WHERE r.patient_id = ? AND r.status = 'final' AND r.appointment_id != ? ${onlyDoctor ? "AND r.doctor_id = ?" : ""}
       ORDER BY r.signed_at DESC LIMIT 6`,
    )
    .bind(patientId, exceptAppt, ...(onlyDoctor ? [onlyDoctor] : []))
    .all<RxRow & { doctor_name: string; date: string }>();
  return results.map((r) => ({ id: r.id, number: r.number, signedAt: r.signed_at, date: r.date, doctorId: r.doctor_id, doctorName: r.doctor_name, data: JSON.parse(r.data) as RxData }));
}

prescriptionRoutes.get("/visits/:id/prescription", requirePermission("patients.view"), async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const appt = await getAppointment(db, c.req.param("id"));
  const access = await assertPatientAccess(c, appt.patient_id);
  const ownOnly = access.hide.includes("history") ? me.id : null;
  let rx = await rxForRequest(c, appt);
  const vitals = access.hide.includes("vitals") ? {} : await withKnownHeight(db, appt.patient_id, vitalsSnapshot(await latestVitals(db, appt.patient_id)));
  const history = await historyFor(db, appt.patient_id, appt.id, ownOnly);
  // Other doctors' prescriptions from this same visit (e.g. the referring doctor's).
  const { results: sameVisit } = await db
    .prepare("SELECT r.id, r.number, r.signed_at, r.data, u.name AS doctor_name FROM prescriptions r JOIN users u ON u.id = r.doctor_id WHERE r.appointment_id = ? AND r.doctor_id != ? AND r.status = 'final'")
    .bind(appt.id, rx?.doctor_id ?? me.id)
    .all<{ id: string; number: string; signed_at: string; data: string; doctor_name: string }>();
  if (!rx) {
    // Not saved yet: hand back an unsaved pad pre-filled with today's complaint and vitals.
    // History, medicines being taken and allergies rarely change: carry them over from the last prescription.
    const last = history[0]?.data;
    const blank: RxData = rxSchema.parse({
      complaints: appt.complaint ?? "",
      vitals,
      history: last?.history ?? "",
      medicationHistory: last?.medicationHistory ?? "",
      allergies: last?.allergies ?? "",
      personalHistory: last?.personalHistory ?? "",
    });
    rx = { id: "", number: null, appointment_id: appt.id, patient_id: appt.patient_id, doctor_id: await writerFor(c), data: JSON.stringify(blank), status: "new", version: 0, share_token: "", created_at: nowIso(), updated_at: nowIso(), signed_at: null };
  }
  const doc = await rxDocument(db, rx, appt, c.env.PUBLIC_SITE_URL);
  if (access.hide.includes("contact")) doc.patient.phone = null;
  return c.json({
    rx: doc,
    liveVitals: vitals,
    previous: history[0] ?? null,
    history,
    sameVisit: ownOnly ? [] : sameVisit.map((r) => ({ id: r.id, number: r.number, signedAt: r.signed_at, doctorName: r.doctor_name, data: JSON.parse(r.data) as RxData })),
    send: await rxSendState(db, appt.id),
  });
});

prescriptionRoutes.put("/visits/:id/prescription", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const data = await readJson(c, rxSchema);
  const appt = await getAppointment(db, c.req.param("id"));
  await assertPatientAccess(c, appt.patient_id);
  const rx = await rxForRequest(c, appt);
  const ts = nowIso();
  const writer = await writerFor(c);
  if (!rx) {
    const id = newId("rx");
    await db
      .prepare("INSERT INTO prescriptions (id, appointment_id, patient_id, doctor_id, data, status, share_token, created_at, updated_at, edited_by, edited_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)")
      .bind(id, appt.id, appt.patient_id, writer, JSON.stringify(data), randomToken(18), ts, ts, writer === me.id ? null : me.id, writer === me.id ? null : ts)
      .run();
    return c.json({ id, status: "draft", updatedAt: ts });
  }
  // Editing a signed prescription turns it back into a draft until it is signed again.
  await db.batch([
    db.prepare("UPDATE prescriptions SET data = ?, status = 'draft', updated_at = ?, edited_by = CASE WHEN doctor_id = ? THEN edited_by ELSE ? END, edited_at = CASE WHEN doctor_id = ? THEN edited_at ELSE ? END WHERE id = ?").bind(JSON.stringify(data), ts, me.id, me.id, me.id, ts, rx.id),
    ...(rx.status === "final" || rx.doctor_id !== me.id ? [auditStmt(db, me.id, "amend_prescription", "prescription", rx.id, { before: JSON.parse(rx.data), doctor: rx.doctor_id, by: me.id })] : []),
  ]);
  return c.json({ id: rx.id, status: "draft", updatedAt: ts });
});

prescriptionRoutes.post("/visits/:id/prescription/sign", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(
    c,
    z.object({
      // auto: when every doctor has finished this visit (default); now: straight away; off: don't send.
      whatsapp: z.enum(["auto", "now", "off"]).optional(),
      sendWhatsApp: z.boolean().optional(), // older clients
      printAtReception: z.boolean().default(false),
    }),
  );
  const mode = body.whatsapp ?? (body.sendWhatsApp === false ? "off" : "auto");
  const appt = await getAppointment(db, c.req.param("id"));
  await assertPatientAccess(c, appt.patient_id);
  const rx = await rxForRequest(c, appt);
  if (!rx) throw new ApiError(409, "Write the prescription first");
  // Another doctor may correct a prescription, but only its own doctor (or the admin) puts a signature on it.
  if (rx.doctor_id !== me.id && me.role !== "admin") throw new ApiError(403, "Only the prescription's own doctor or the admin can sign it", "not_your_rx");
  const data = rxSchema.parse(JSON.parse(rx.data));
  if (!data.medicines.length && !data.investigations.length && !data.advice.trim() && !data.diagnosis.trim()) throw new ApiError(422, "The prescription is empty");
  const ts = nowIso();
  let number = rx.number;
  if (!number) {
    const name = `rx_${fy(istNow().date)}`;
    await db.prepare("INSERT OR IGNORE INTO counters (name, value) VALUES (?, 0)").bind(name).run();
    const n = await db.prepare("UPDATE counters SET value = value + 1 WHERE name = ? RETURNING value").bind(name).first<{ value: number }>();
    number = `RX/${fy(istNow().date)}/${String(n!.value).padStart(4, "0")}`;
  }
  const visit = await db.prepare("SELECT id FROM visits WHERE appointment_id = ?").bind(appt.id).first<{ id: string }>();
  const text = rxText(data);
  // The visit note belongs to the visit's own doctor; a referred doctor's notes live in their prescription.
  const ownsVisit = !appt.assigned_doctor_id || appt.assigned_doctor_id === rx.doctor_id;
  const visitStmt = !ownsVisit
    ? db.prepare("SELECT 1")
    : visit
    ? db
        .prepare("UPDATE visits SET complaints = ?, diagnosis = ?, prescription = ?, advice = ?, followup_date = ?, updated_by = ?, updated_at = ? WHERE id = ?")
        .bind(data.complaints || null, data.diagnosis || null, text || null, data.advice || null, data.followupDate, me.id, ts, visit.id)
    : db
        .prepare(`INSERT INTO visits (id, patient_id, appointment_id, date, complaints, diagnosis, prescription, advice, followup_date, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(newId("vis"), appt.patient_id, appt.id, appt.date, data.complaints || null, data.diagnosis || null, text || null, data.advice || null, data.followupDate, me.id, me.id, ts, ts);
  const stmts = [
    db.prepare("UPDATE prescriptions SET number = ?, status = 'final', version = version + 1, wa_mode = ?, signed_at = ?, updated_at = ? WHERE id = ?").bind(number, mode, ts, ts, rx.id),
    visitStmt,
    db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(ts, appt.id),
    auditStmt(db, me.id, "sign_prescription", "prescription", rx.id, { number, version: rx.version + 1 }),
  ];
  if (body.printAtReception) stmts.push(db.prepare("INSERT INTO print_jobs (id, prescription_id, target, created_by, created_at) VALUES (?, ?, 'reception', ?, ?)").bind(newId("prt"), rx.id, me.id, ts));
  await db.batch(stmts);
  await followupFromRx(db, appt, data.followupDate, ownsVisit, me.id);
  let whatsapp: string | null = null;
  if (mode === "now") whatsapp = await sendVisitPrescriptions(c.env, c.executionCtx, appt.id);
  else if (mode === "auto") whatsapp = (await maybeSendPrescriptions(c.env, c.executionCtx, appt.id)) ?? "waiting";
  return c.json({ id: rx.id, number, whatsapp, send: await rxSendState(db, appt.id) });
});

/**
 * Follow-up reminders from a signed prescription, the same way the doctor's
 * Finish schedules them. The visit's own doctor sets (or clears) the date; a
 * referred doctor's date is used when it is earlier than the one already set.
 */
async function followupFromRx(db: D1Database, appt: AppointmentView, date: string | null, ownsVisit: boolean, userId: string) {
  let visit = await db.prepare("SELECT id, followup_date FROM visits WHERE appointment_id = ?").bind(appt.id).first<{ id: string; followup_date: string | null }>();
  if (!ownsVisit) {
    if (!date) return;
    const ts = nowIso();
    if (visit) {
      await db.prepare("UPDATE visits SET followup_date = CASE WHEN followup_date IS NULL OR followup_date > ? THEN ? ELSE followup_date END, updated_at = ? WHERE id = ?").bind(date, date, ts, visit.id).run();
    } else {
      await db
        .prepare("INSERT INTO visits (id, patient_id, appointment_id, date, followup_date, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(newId("vis"), appt.patient_id, appt.id, appt.date, date, userId, userId, ts, ts)
        .run();
    }
    visit = await db.prepare("SELECT id, followup_date FROM visits WHERE appointment_id = ?").bind(appt.id).first<{ id: string; followup_date: string | null }>();
  }
  if (visit) await scheduleVisitFollowups(db, { id: visit.id, patient_id: appt.patient_id, followup_date: visit.followup_date }, appt.patient_phone);
}

/**
 * Medicine suggestions as the doctor types: their own earlier prescriptions
 * (with the dose they usually give), what the pharmacy has in stock, other
 * doctors' prescriptions here, then a starter list of common names.
 */
prescriptionRoutes.get("/prescriptions/medicines", requirePermission("records.clinical"), async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const q = (c.req.query("q") ?? "").trim().slice(0, 30).replace(/[%_]/g, "");
  if (q.length < 2) return c.json({ medicines: [] });
  const like = `%${q}%`;
  const month = istNow().date.slice(0, 7);
  const [mine, others, stock] = await Promise.all([
    db
      .prepare(
        `SELECT json_extract(m.value, '$.name') AS name, json_extract(m.value, '$.dose') AS dose, json_extract(m.value, '$.timing') AS timing,
                json_extract(m.value, '$.duration') AS duration, json_extract(m.value, '$.itemId') AS itemId, COUNT(*) AS n, MAX(p.updated_at) AS last
         FROM prescriptions p, json_each(p.data, '$.medicines') m
         WHERE p.status = 'final' AND p.doctor_id = ? AND json_extract(m.value, '$.name') LIKE ? GROUP BY lower(json_extract(m.value, '$.name')) ORDER BY n DESC, last DESC LIMIT 8`,
      )
      .bind(me.id, like)
      .all<{ name: string; dose: string; timing: string; duration: string; itemId: string | null; n: number }>(),
    db
      .prepare(
        `SELECT json_extract(m.value, '$.name') AS name, json_extract(m.value, '$.itemId') AS itemId, COUNT(*) AS n
         FROM prescriptions p, json_each(p.data, '$.medicines') m
         WHERE p.status = 'final' AND p.doctor_id != ? AND json_extract(m.value, '$.name') LIKE ? GROUP BY lower(json_extract(m.value, '$.name')) ORDER BY n DESC LIMIT 5`,
      )
      .bind(me.id, like)
      .all<{ name: string; itemId: string | null; n: number }>(),
    db
      .prepare(
        `SELECT i.id, i.name, i.strength, i.form, i.generic, i.unit, (SELECT COALESCE(SUM(qty), 0) FROM pharmacy_batches b WHERE b.item_id = i.id AND b.expiry >= ?) AS stock
         FROM pharmacy_items i WHERE i.active = 1 AND (i.name LIKE ? OR i.generic LIKE ?) ORDER BY stock = 0, i.name LIMIT 8`,
      )
      .bind(month, like, like)
      .all<{ id: string; name: string; strength: string; form: string; generic: string; unit: string; stock: number }>(),
  ]);
  const prefix = (f: string) => ({ tablet: "Tab.", capsule: "Cap.", syrup: "Syp.", suspension: "Susp.", injection: "Inj.", cream: "Cream", ointment: "Oint.", gel: "Gel", drops: "Drops", powder: "Powder", inhaler: "Inhaler" })[f] ?? "";
  const stockById = new Map(stock.results.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const out: { name: string; dose: string; timing: string; duration: string; itemId: string | null; stock: number | null; generic: string; source: string; uses: number }[] = [];
  const push = (m: (typeof out)[number]) => {
    const k = m.name.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(k)) return;
    seen.add(k);
    out.push(m);
  };
  for (const m of mine.results) push({ name: m.name, dose: m.dose ?? "", timing: m.timing ?? "", duration: m.duration ?? "", itemId: m.itemId, stock: m.itemId ? stockById.get(m.itemId)?.stock ?? null : null, generic: m.itemId ? stockById.get(m.itemId)?.generic ?? "" : "", source: "mine", uses: m.n });
  for (const s of stock.results) push({ name: [prefix(s.form), s.name, s.strength].filter(Boolean).join(" "), dose: "", timing: "", duration: "", itemId: s.id, stock: s.stock, generic: s.generic, source: "stock", uses: 0 });
  for (const m of others.results) push({ name: m.name, dose: "", timing: "", duration: "", itemId: m.itemId, stock: null, generic: "", source: "clinic", uses: m.n });
  const ql = q.toLowerCase();
  for (const n of COMMON_MEDICINES.filter((x) => x.toLowerCase().includes(ql)).slice(0, 6)) push({ name: n, dose: "", timing: "", duration: "", itemId: null, stock: null, generic: "", source: "common", uses: 0 });
  return c.json({ medicines: out.slice(0, 14) });
});

/** Line suggestions for complaints, history, examination, diagnosis, advice and tests. */
prescriptionRoutes.get("/prescriptions/phrases", requirePermission("records.clinical"), async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const field = c.req.query("field") as PhraseField;
  if (!(field in COMMON_PHRASES)) throw new ApiError(422, "Unknown field");
  const q = (c.req.query("q") ?? "").trim().slice(0, 30).replace(/[%_]/g, "");
  if (q.length < 2) return c.json({ phrases: [], templates: [] });
  const like = `%${q}%`;
  const rows =
    field === "investigation"
      ? (
          await db
            .prepare(
              `SELECT json_extract(m.value, '$.name') AS text, COUNT(*) AS n FROM prescriptions p, json_each(p.data, '$.investigations') m
               WHERE p.status = 'final' AND p.doctor_id = ? AND json_extract(m.value, '$.name') LIKE ? GROUP BY lower(text) ORDER BY n DESC LIMIT 8`,
            )
            .bind(me.id, like)
            .all<{ text: string; n: number }>()
        ).results
      : (
          await db
            .prepare(`SELECT json_extract(data, '$.' || ?) AS text FROM prescriptions WHERE status = 'final' AND doctor_id = ? AND json_extract(data, '$.' || ?) LIKE ? ORDER BY signed_at DESC LIMIT 60`)
            .bind(field, me.id, field, like)
            .all<{ text: string }>()
        ).results;
  const ql = q.toLowerCase();
  const count = new Map<string, { text: string; n: number }>();
  for (const r of rows) {
    // One suggestion per line or sentence of what was written before.
    for (const line of String(r.text ?? "").split(/\n|(?<=\.)\s+/)) {
      const t = line.trim().replace(/\.$/, "");
      if (t.length < 3 || !t.toLowerCase().includes(ql)) continue;
      const k = t.toLowerCase();
      const cur = count.get(k);
      count.set(k, { text: cur?.text ?? t, n: (cur?.n ?? 0) + ((r as { n?: number }).n ?? 1) });
    }
  }
  const mine = [...count.values()].sort((a, b) => b.n - a.n).map((x) => ({ text: x.text, source: "mine" as const }));
  const common = COMMON_PHRASES[field].filter((p) => p.toLowerCase().includes(ql) && !count.has(p.toLowerCase())).map((text) => ({ text, source: "common" as const }));
  // Saved prescription sets whose name matches (offered on the diagnosis line).
  const templates =
    field === "diagnosis"
      ? (await db.prepare("SELECT id, name, uses FROM rx_templates WHERE doctor_id = ? AND name LIKE ? ORDER BY uses DESC LIMIT 4").bind(me.id, like).all<{ id: string; name: string; uses: number }>()).results
      : [];
  return c.json({ phrases: [...mine, ...common].slice(0, 8), templates });
});

// ─── Saved prescription sets (templates) ──────────────────────────────────

prescriptionRoutes.get("/prescriptions/templates", requirePermission("records.clinical"), async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, name, data, uses, updated_at FROM rx_templates WHERE doctor_id = ? ORDER BY uses DESC, name").bind(c.get("user").id).all<{ data: string }>();
  return c.json({ templates: results.map((t) => ({ ...t, data: JSON.parse(t.data) })) });
});

prescriptionRoutes.post("/prescriptions/templates", requirePermission("records.clinical"), async (c) => {
  const body = await readJson(c, z.object({ name: z.string().trim().min(2).max(80), data: rxSchema }));
  const db = c.env.DB;
  const me = c.get("user");
  // A set keeps the treatment, not this patient's notes or vitals.
  const data = { ...body.data, complaints: "", history: "", examination: "", vitals: {}, followupDate: null };
  const ts = nowIso();
  const existing = await db.prepare("SELECT id FROM rx_templates WHERE doctor_id = ? AND lower(name) = lower(?)").bind(me.id, body.name).first<{ id: string }>();
  if (existing) {
    await db.prepare("UPDATE rx_templates SET data = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(data), ts, existing.id).run();
    return c.json({ id: existing.id, updated: true });
  }
  const id = newId("tpl");
  await db.prepare("INSERT INTO rx_templates (id, doctor_id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, me.id, body.name, JSON.stringify(data), ts, ts).run();
  return c.json({ id }, 201);
});

prescriptionRoutes.post("/prescriptions/templates/:id/use", requirePermission("records.clinical"), async (c) => {
  const row = await c.env.DB.prepare("UPDATE rx_templates SET uses = uses + 1 WHERE id = ? AND doctor_id = ? RETURNING data").bind(c.req.param("id"), c.get("user").id).first<{ data: string }>();
  if (!row) throw new ApiError(404, "Template not found");
  return c.json({ data: JSON.parse(row.data) });
});

prescriptionRoutes.delete("/prescriptions/templates/:id", requirePermission("records.clinical"), async (c) => {
  await c.env.DB.prepare("DELETE FROM rx_templates WHERE id = ? AND doctor_id = ?").bind(c.req.param("id"), c.get("user").id).run();
  return c.json({ ok: true });
});

prescriptionRoutes.get("/prescriptions/:id", requirePermission("patients.view"), async (c) => {
  const db = c.env.DB;
  const rx = await db.prepare("SELECT * FROM prescriptions WHERE id = ?").bind(c.req.param("id")).first<RxRow>();
  if (!rx) throw new ApiError(404, "Prescription not found");
  const me = c.get("user");
  const access = await assertPatientAccess(c, rx.patient_id);
  if (access.hide.includes("history") && rx.doctor_id !== me.id) {
    // Departments and the referred doctor still need the prescriptions of a visit they are working on.
    const working = await db.prepare("SELECT 1 FROM tasks WHERE appointment_id = ? AND assigned_to = ? AND kind = 'consult'").bind(rx.appointment_id, me.id).first();
    if (!working) throw new ApiError(403, "Other doctors' prescriptions are hidden for your account");
  }
  const doc = await rxDocument(db, rx, await getAppointment(db, rx.appointment_id), c.env.PUBLIC_SITE_URL);
  if (access.hide.includes("contact")) doc.patient.phone = null;
  // Read audit: who opened which prescription.
  await auditStmt(db, me.id, "view", "prescription", rx.id, { patient: rx.patient_id }).run();
  return c.json({ rx: doc });
});

prescriptionRoutes.post("/prescriptions/:id/print", requirePermission("bookings.view"), async (c) => {
  const db = c.env.DB;
  const rx = await db.prepare("SELECT id, status, patient_id FROM prescriptions WHERE id = ?").bind(c.req.param("id")).first<{ id: string; status: string; patient_id: string }>();
  if (!rx || rx.status !== "final") throw new ApiError(409, "Sign the prescription before printing");
  await assertPatientAccess(c, rx.patient_id);
  await db.prepare("INSERT INTO print_jobs (id, prescription_id, target, created_by, created_at) VALUES (?, ?, 'reception', ?, ?)").bind(newId("prt"), rx.id, c.get("user").id, nowIso()).run();
  return c.json({ ok: true });
});

prescriptionRoutes.post("/print-jobs/:id/done", async (c) => {
  if (!can(c, "frontdesk.manage") && !can(c, "records.clinical")) throw new ApiError(403, "Not allowed");
  await c.env.DB.prepare("UPDATE print_jobs SET printed_at = ?, printed_by = ? WHERE id = ? AND printed_at IS NULL").bind(nowIso(), c.get("user").id, c.req.param("id")).run();
  return c.json({ ok: true });
});
