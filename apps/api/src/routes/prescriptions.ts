/**
 * Digital prescriptions. The doctor writes on an on-screen pad that looks like
 * the clinic letterhead; signing it saves it to the patient's file, sends the
 * patient a WhatsApp link and (optionally) prints it at reception.
 */
import { ORDERABLE, isDate, istNow, type Department } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { newId, randomToken } from "../lib/crypto";
import { auditStmt, getSettings, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { getAppointment, tokenLabel, type AppointmentView } from "../services/booking";
import { assertPatientAccess, getProfile, padFor } from "../services/doctors";
import { maybeSendPrescriptions, rxSendState, sendVisitPrescriptions } from "../services/rxsend";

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
  investigations: z.array(z.object({ name: z.string().trim().min(1).max(160), department: z.enum(TEST_DEPTS).nullable().default(null) })).max(20).default([]),
  advice: s(2000),
  followupDate: z.string().refine(isDate).nullable().default(null),
  pharmacy: z.boolean().default(true),
});
export type RxData = z.infer<typeof rxSchema>;

type RxRow = { id: string; number: string | null; appointment_id: string; patient_id: string; doctor_id: string; data: string; status: string; version: number; share_token: string; created_at: string; updated_at: string; signed_at: string | null; wa_mode?: string; wa_sent_version?: number };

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
  if (v.sugar_mgdl != null) out.Sugar = `${v.sugar_mgdl}`;
  return out;
}

/** Everything needed to draw the pad: letterhead, patient line, the prescription. */
export async function rxDocument(db: D1Database, rx: RxRow, appt: AppointmentView) {
  const { clinic } = await getSettings(db, ["clinic"]);
  const pad = await db.prepare("SELECT value FROM settings WHERE key = 'rx_pad'").first<{ value: string }>();
  const doctor = await db.prepare("SELECT name FROM users WHERE id = ?").bind(rx.doctor_id).first<{ name: string }>();
  const profile = await getProfile(db, rx.doctor_id);
  return {
    id: rx.id,
    number: rx.number,
    status: rx.status,
    version: rx.version,
    signedAt: rx.signed_at,
    updatedAt: rx.updated_at,
    data: JSON.parse(rx.data) as RxData,
    pad: padFor(pad ? JSON.parse(pad.value) : {}, doctor?.name ?? "", profile),
    doctorId: rx.doctor_id,
    speciality: profile?.speciality_en ?? "",
    waMode: rx.wa_mode ?? "auto",
    sentVersion: rx.wa_sent_version ?? 0,
    clinic: { nameEn: clinic.nameEn, nameHi: clinic.nameHi, addressEn: clinic.addressEn, appointmentPhone: clinic.appointmentPhone, doctorPhone: profile && !profile.is_primary ? undefined : clinic.doctorPhone },
    doctorName: doctor?.name ?? "",
    patient: { name: appt.patient_name, uid: appt.patient_uid, age: appt.patient_age, gender: appt.patient_gender, phone: appt.patient_phone },
    visit: { date: appt.date, token: tokenLabel(appt), service: appt.service_name_en },
  };
}

async function loadRxForVisit(db: D1Database, apptId: string, doctorId: string) {
  return db.prepare("SELECT * FROM prescriptions WHERE appointment_id = ? AND doctor_id = ?").bind(apptId, doctorId).first<RxRow>();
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
  let rx = await loadRxForVisit(db, appt.id, me.id);
  const vitals = access.hide.includes("vitals") ? {} : vitalsSnapshot(await latestVitals(db, appt.patient_id));
  const history = await historyFor(db, appt.patient_id, appt.id, ownOnly);
  // Other doctors' prescriptions from this same visit (e.g. the referring doctor's).
  const { results: sameVisit } = await db
    .prepare("SELECT r.id, r.number, r.signed_at, r.data, u.name AS doctor_name FROM prescriptions r JOIN users u ON u.id = r.doctor_id WHERE r.appointment_id = ? AND r.doctor_id != ? AND r.status = 'final'")
    .bind(appt.id, me.id)
    .all<{ id: string; number: string; signed_at: string; data: string; doctor_name: string }>();
  if (!rx) {
    // Not saved yet: hand back an unsaved pad pre-filled with today's complaint and vitals.
    const blank: RxData = rxSchema.parse({ complaints: appt.complaint ?? "", vitals });
    rx = { id: "", number: null, appointment_id: appt.id, patient_id: appt.patient_id, doctor_id: me.id, data: JSON.stringify(blank), status: "new", version: 0, share_token: "", created_at: nowIso(), updated_at: nowIso(), signed_at: null };
  }
  const doc = await rxDocument(db, rx, appt);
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
  const rx = await loadRxForVisit(db, appt.id, me.id);
  const ts = nowIso();
  if (!rx) {
    const id = newId("rx");
    await db
      .prepare("INSERT INTO prescriptions (id, appointment_id, patient_id, doctor_id, data, status, share_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)")
      .bind(id, appt.id, appt.patient_id, me.id, JSON.stringify(data), randomToken(18), ts, ts)
      .run();
    return c.json({ id, status: "draft", updatedAt: ts });
  }
  // Editing a signed prescription turns it back into a draft until it is signed again.
  await db.batch([
    db.prepare("UPDATE prescriptions SET data = ?, status = 'draft', updated_at = ? WHERE id = ?").bind(JSON.stringify(data), ts, rx.id),
    ...(rx.status === "final" ? [auditStmt(db, me.id, "amend_prescription", "prescription", rx.id, { before: JSON.parse(rx.data) })] : []),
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
  const rx = await loadRxForVisit(db, appt.id, me.id);
  if (!rx) throw new ApiError(409, "Write the prescription first");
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
  const ownsVisit = !appt.doctor_id || appt.doctor_id === me.id;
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
  let whatsapp: string | null = null;
  if (mode === "now") whatsapp = await sendVisitPrescriptions(c.env, c.executionCtx, appt.id);
  else if (mode === "auto") whatsapp = (await maybeSendPrescriptions(c.env, c.executionCtx, appt.id)) ?? "waiting";
  return c.json({ id: rx.id, number, whatsapp, send: await rxSendState(db, appt.id) });
});

prescriptionRoutes.get("/prescriptions/medicines", requirePermission("records.clinical"), async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const { results } = await c.env.DB.prepare(
    `SELECT json_extract(m.value, '$.name') AS name, json_extract(m.value, '$.dose') AS dose, json_extract(m.value, '$.timing') AS timing,
            json_extract(m.value, '$.duration') AS duration, COUNT(*) AS n, MAX(p.updated_at) AS last
     FROM prescriptions p, json_each(p.data, '$.medicines') m
     WHERE p.status = 'final' AND json_extract(m.value, '$.name') LIKE ? GROUP BY lower(json_extract(m.value, '$.name')) ORDER BY n DESC, last DESC LIMIT 12`,
  )
    .bind(`%${q.replace(/[%_]/g, "")}%`)
    .all();
  return c.json({ medicines: results });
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
  return c.json({ rx: await rxDocument(db, rx, await getAppointment(db, rx.appointment_id)) });
});

prescriptionRoutes.post("/prescriptions/:id/print", requirePermission("bookings.view"), async (c) => {
  const db = c.env.DB;
  const rx = await db.prepare("SELECT id, status FROM prescriptions WHERE id = ?").bind(c.req.param("id")).first<{ id: string; status: string }>();
  if (!rx || rx.status !== "final") throw new ApiError(409, "Sign the prescription before printing");
  await db.prepare("INSERT INTO print_jobs (id, prescription_id, target, created_by, created_at) VALUES (?, ?, 'reception', ?, ?)").bind(newId("prt"), rx.id, c.get("user").id, nowIso()).run();
  return c.json({ ok: true });
});

prescriptionRoutes.post("/print-jobs/:id/done", async (c) => {
  if (!can(c, "frontdesk.manage") && !can(c, "records.clinical")) throw new ApiError(403, "Not allowed");
  await c.env.DB.prepare("UPDATE print_jobs SET printed_at = ?, printed_by = ? WHERE id = ? AND printed_at IS NULL").bind(nowIso(), c.get("user").id, c.req.param("id")).run();
  return c.json({ ok: true });
});
