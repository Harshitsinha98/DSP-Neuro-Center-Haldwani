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
import { notifyPrescription } from "../services/notifications";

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

type RxRow = { id: string; number: string | null; appointment_id: string; patient_id: string; doctor_id: string; data: string; status: string; version: number; share_token: string; created_at: string; updated_at: string; signed_at: string | null };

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
  return {
    id: rx.id,
    number: rx.number,
    status: rx.status,
    version: rx.version,
    signedAt: rx.signed_at,
    updatedAt: rx.updated_at,
    data: JSON.parse(rx.data) as RxData,
    pad: pad ? JSON.parse(pad.value) : {},
    clinic: { nameEn: clinic.nameEn, nameHi: clinic.nameHi, addressEn: clinic.addressEn, appointmentPhone: clinic.appointmentPhone, doctorPhone: clinic.doctorPhone },
    doctorName: doctor?.name ?? "",
    patient: { name: appt.patient_name, uid: appt.patient_uid, age: appt.patient_age, gender: appt.patient_gender, phone: appt.patient_phone },
    visit: { date: appt.date, token: tokenLabel(appt), service: appt.service_name_en },
  };
}

async function loadRxForVisit(db: D1Database, apptId: string) {
  return db.prepare("SELECT * FROM prescriptions WHERE appointment_id = ?").bind(apptId).first<RxRow>();
}

prescriptionRoutes.get("/visits/:id/prescription", requirePermission("patients.view"), async (c) => {
  const db = c.env.DB;
  const appt = await getAppointment(db, c.req.param("id"));
  let rx = await loadRxForVisit(db, appt.id);
  const vitals = vitalsSnapshot(await latestVitals(db, appt.patient_id));
  const previous = await db
    .prepare("SELECT * FROM prescriptions WHERE patient_id = ? AND appointment_id != ? AND status = 'final' ORDER BY signed_at DESC LIMIT 1")
    .bind(appt.patient_id, appt.id)
    .first<RxRow>();
  if (!rx) {
    // Not saved yet: hand back an unsaved pad pre-filled with today's complaint and vitals.
    const blank: RxData = rxSchema.parse({ complaints: appt.complaint ?? "", vitals });
    rx = { id: "", number: null, appointment_id: appt.id, patient_id: appt.patient_id, doctor_id: c.get("user").id, data: JSON.stringify(blank), status: "new", version: 0, share_token: "", created_at: nowIso(), updated_at: nowIso(), signed_at: null };
  }
  const doc = await rxDocument(db, rx, appt);
  return c.json({
    rx: doc,
    liveVitals: vitals,
    previous: previous ? { id: previous.id, number: previous.number, signedAt: previous.signed_at, data: JSON.parse(previous.data) as RxData } : null,
  });
});

prescriptionRoutes.put("/visits/:id/prescription", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const data = await readJson(c, rxSchema);
  const appt = await getAppointment(db, c.req.param("id"));
  const rx = await loadRxForVisit(db, appt.id);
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
  const body = await readJson(c, z.object({ sendWhatsApp: z.boolean().default(true), printAtReception: z.boolean().default(false) }));
  const appt = await getAppointment(db, c.req.param("id"));
  const rx = await loadRxForVisit(db, appt.id);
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
  const visitStmt = visit
    ? db
        .prepare("UPDATE visits SET complaints = ?, diagnosis = ?, prescription = ?, advice = ?, followup_date = ?, updated_by = ?, updated_at = ? WHERE id = ?")
        .bind(data.complaints || null, data.diagnosis || null, text || null, data.advice || null, data.followupDate, me.id, ts, visit.id)
    : db
        .prepare(`INSERT INTO visits (id, patient_id, appointment_id, date, complaints, diagnosis, prescription, advice, followup_date, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(newId("vis"), appt.patient_id, appt.id, appt.date, data.complaints || null, data.diagnosis || null, text || null, data.advice || null, data.followupDate, me.id, me.id, ts, ts);
  const stmts = [
    db.prepare("UPDATE prescriptions SET number = ?, status = 'final', version = version + 1, doctor_id = ?, signed_at = ?, updated_at = ? WHERE id = ?").bind(number, me.id, ts, ts, rx.id),
    visitStmt,
    db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(ts, appt.id),
    auditStmt(db, me.id, "sign_prescription", "prescription", rx.id, { number, version: rx.version + 1 }),
  ];
  if (body.printAtReception) stmts.push(db.prepare("INSERT INTO print_jobs (id, prescription_id, target, created_by, created_at) VALUES (?, ?, 'reception', ?, ?)").bind(newId("prt"), rx.id, me.id, ts));
  await db.batch(stmts);
  let whatsapp: string | null = null;
  if (body.sendWhatsApp) whatsapp = await notifyPrescription(c.env, c.executionCtx, appt);
  return c.json({ id: rx.id, number, whatsapp });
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
