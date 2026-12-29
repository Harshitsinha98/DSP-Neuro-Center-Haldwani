import { GENDERS, isDate, istNow, normalizeIndianMobile } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { newId } from "../lib/crypto";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { APPOINTMENT_SELECT, nextPatientUid, tokenLabel, type AppointmentView } from "../services/booking";
import { VISIT_DOCTOR_SQL, accessFor, assertPatientAccess } from "../services/doctors";
import { scheduleVisitFollowups } from "../services/notifications";

export const patientRoutes = new Hono<AppEnv>();

const ATTACHMENT_CATEGORIES = ["xray", "ncv_emg_eeg", "mri_ct", "lab", "prescription", "receipt", "photo", "other"] as const;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

patientRoutes.get("/", requirePermission("patients.view"), async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const db = c.env.DB;
  const access = await accessFor(c);
  const me = c.get("user");
  // Doctors limited to their own patients only find patients sent to them.
  const own =
    access.scope === "assigned"
      ? ` AND id IN (SELECT a.patient_id FROM appointments a JOIN services s ON s.id = a.service_id WHERE ${VISIT_DOCTOR_SQL} = ? UNION SELECT patient_id FROM tasks WHERE kind = 'consult' AND assigned_to = ?)`
      : "";
  const ownBinds = access.scope === "assigned" ? [me.id, me.id] : [];
  const hidePhone = access.hide.includes("contact");
  const strip = (rows: Record<string, unknown>[]) => (hidePhone ? rows.map((r) => ({ ...r, phone: null })) : rows);
  if (!q) {
    const { results } = await db
      .prepare(`SELECT id, uid, name, phone, age, gender, updated_at FROM patients WHERE archived = 0${own} ORDER BY updated_at DESC LIMIT 30`)
      .bind(...ownBinds)
      .all();
    return c.json({ patients: strip(results) });
  }
  const digits = q.replace(/\D/g, "");
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const { results } = await db
    .prepare(
      `SELECT id, uid, name, phone, age, gender, updated_at FROM patients
       WHERE archived = 0${own} AND (uid = upper(?) OR name LIKE ? ${digits.length >= 4 && !hidePhone ? "OR phone LIKE ?" : ""})
       ORDER BY updated_at DESC LIMIT 30`,
    )
    .bind(...ownBinds, ...(digits.length >= 4 && !hidePhone ? [q, like, `%${digits}%`] : [q, like]))
    .all();
  return c.json({ patients: strip(results) });
});

const patientSchema = z.object({
  name: z.string().trim().min(2).max(80),
  phone: z.string().min(10).max(16),
  age: z.coerce.number().int().min(0).max(120).nullable().optional(),
  gender: z.enum(GENDERS).nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  whatsappOptIn: z.boolean().optional(),
});

patientRoutes.post("/", requirePermission("patients.manage"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, patientSchema);
  const phone = normalizeIndianMobile(body.phone);
  if (!phone) throw new ApiError(422, "phone: Enter a valid mobile number");
  const db = c.env.DB;
  const id = newId("pat");
  const uid = await nextPatientUid(db);
  const ts = nowIso();
  await db.batch([
    db
      .prepare(
        `INSERT INTO patients (id, uid, name, phone, age, gender, address, notes, whatsapp_opt_in, whatsapp_opt_in_at, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, uid, body.name, phone, body.age ?? null, body.gender ?? null, body.address ?? null, body.notes ?? null, body.whatsappOptIn ? 1 : 0, body.whatsappOptIn ? ts : null, me.id, ts, ts),
    auditStmt(db, me.id, "create", "patient", id),
  ]);
  return c.json({ id, uid }, 201);
});

patientRoutes.get("/:id", requirePermission("patients.view"), async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const patient = await db.prepare("SELECT * FROM patients WHERE id = ? OR uid = upper(?)").bind(id, id).first<any>();
  if (!patient) throw new ApiError(404, "Patient not found");
  const access = await assertPatientAccess(c, patient.id);
  const me = c.get("user");
  const [visits, vitals, attachments, appts, tasks, bills, rxs] = await Promise.all([
    db.prepare("SELECT * FROM visits WHERE patient_id = ? ORDER BY date DESC, created_at DESC LIMIT 100").bind(patient.id).all(),
    db.prepare("SELECT * FROM vitals WHERE patient_id = ? ORDER BY recorded_at DESC LIMIT 100").bind(patient.id).all(),
    db
      .prepare("SELECT id, visit_id, task_id, category, content_type, size_bytes, caption, taken_on, created_at, uploaded_by FROM attachments WHERE patient_id = ? AND archived = 0 ORDER BY created_at DESC")
      .bind(patient.id)
      .all(),
    db.prepare(`${APPOINTMENT_SELECT} WHERE a.patient_id = ? ORDER BY a.date DESC, a.slot_start DESC LIMIT 50`).bind(patient.id).all<AppointmentView>(),
    db
      .prepare(
        `SELECT t.id, t.appointment_id, t.kind, t.department, t.title, t.instructions, t.status, t.result_note, t.amount, t.created_at, t.done_at, u.name AS done_name
         FROM tasks t LEFT JOIN users u ON u.id = t.done_by WHERE t.patient_id = ? ORDER BY t.created_at DESC LIMIT 200`,
      )
      .bind(patient.id)
      .all(),
    db.prepare("SELECT id, number, appointment_id, date, total, cash, upi, card, online, discount, cancelled, created_at FROM bills WHERE patient_id = ? ORDER BY created_at DESC LIMIT 100").bind(patient.id).all(),
    db
      .prepare("SELECT r.id, r.number, r.appointment_id, r.doctor_id, u.name AS doctor_name, r.status, r.data, r.signed_at, r.updated_at FROM prescriptions r JOIN users u ON u.id = r.doctor_id WHERE r.patient_id = ? AND r.status = 'final' ORDER BY r.signed_at DESC LIMIT 100")
      .bind(patient.id)
      .all<{ data: string; doctor_id: string; appointment_id: string }>(),
  ]);
  // Sections the admin hid from this doctor. Their own work always stays visible.
  const hide = new Set(access.hide);
  const appointmentsOut = appts.results.map(({ manage_token: _s, ...a }) => ({ ...a, token: tokenLabel(a) }));
  const mineAppt = new Set(appts.results.filter((a) => a.doctor_id === me.id).map((a) => a.id));
  const tasksOut = (tasks.results as { id: string; appointment_id: string; kind: string; amount: number | null }[])
    .filter((t) => !hide.has("tests") || t.kind !== "test" || mineAppt.has(t.appointment_id))
    .map((t) => (hide.has("billing") ? { ...t, amount: null } : t));
  return c.json({
    patient: hide.has("contact") ? { ...patient, phone: null, address: null } : patient,
    visits: hide.has("history") ? (visits.results as { appointment_id: string | null }[]).filter((v) => v.appointment_id && mineAppt.has(v.appointment_id)) : visits.results,
    vitals: hide.has("vitals") ? [] : vitals.results,
    attachments: hide.has("reports") ? [] : attachments.results,
    appointments: appointmentsOut,
    tasks: tasksOut,
    bills: hide.has("billing") ? [] : bills.results,
    prescriptions: rxs.results.filter((r) => !hide.has("history") || r.doctor_id === me.id).map((r) => ({ ...r, data: JSON.parse(r.data) })),
    canEditClinical: can(c, "records.clinical"),
    hidden: [...hide],
  });
});

patientRoutes.patch("/:id", requirePermission("patients.manage"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, patientSchema.partial());
  const db = c.env.DB;
  const id = c.req.param("id");
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, col] of [["name", "name"], ["age", "age"], ["gender", "gender"], ["address", "address"], ["notes", "notes"]] as const) {
    if (body[key] !== undefined) (sets.push(`${col} = ?`), values.push(body[key]));
  }
  if (body.phone !== undefined) {
    const phone = normalizeIndianMobile(body.phone);
    if (!phone) throw new ApiError(422, "phone: Enter a valid mobile number");
    sets.push("phone = ?");
    values.push(phone);
  }
  if (body.whatsappOptIn !== undefined) {
    sets.push("whatsapp_opt_in = ?", "whatsapp_opt_in_at = ?");
    values.push(body.whatsappOptIn ? 1 : 0, body.whatsappOptIn ? nowIso() : null);
  }
  if (!sets.length) return c.json({ ok: true });
  sets.push("updated_at = ?");
  values.push(nowIso());
  const res = await db.batch([
    db.prepare(`UPDATE patients SET ${sets.join(", ")} WHERE id = ?`).bind(...values, id),
    auditStmt(db, me.id, "update", "patient", id, body),
  ]);
  if (!res[0]!.meta.changes) throw new ApiError(404, "Patient not found");
  return c.json({ ok: true });
});

// ─── Visits (clinical notes) ───────────────────────────────────────────────

const visitSchema = z.object({
  appointmentId: z.string().nullable().optional(),
  date: z.string().refine(isDate).optional(),
  complaints: z.string().max(4000).nullable().optional(),
  diagnosis: z.string().max(4000).nullable().optional(),
  prescription: z.string().max(8000).nullable().optional(),
  advice: z.string().max(4000).nullable().optional(),
  followupDate: z.string().refine(isDate).nullable().optional(),
});

function assertClinicalFields(c: any, body: z.infer<typeof visitSchema>) {
  const clinical = body.diagnosis !== undefined || body.prescription !== undefined || body.advice !== undefined || body.followupDate !== undefined;
  if (clinical && !can(c, "records.clinical")) throw new ApiError(403, "Only the doctor can write diagnosis, prescription or follow-up");
}

patientRoutes.post("/:id/visits", requirePermission("records.vitals"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, visitSchema);
  assertClinicalFields(c, body);
  const db = c.env.DB;
  const patient = await db.prepare("SELECT id, phone FROM patients WHERE id = ?").bind(c.req.param("id")).first<{ id: string; phone: string }>();
  if (!patient) throw new ApiError(404, "Patient not found");
  const id = newId("vis");
  const ts = nowIso();
  const date = body.date ?? istNow().date;
  await db.batch([
    db
      .prepare(
        `INSERT INTO visits (id, patient_id, appointment_id, date, complaints, diagnosis, prescription, advice, followup_date, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, patient.id, body.appointmentId ?? null, date, body.complaints ?? null, body.diagnosis ?? null, body.prescription ?? null, body.advice ?? null, body.followupDate ?? null, me.id, me.id, ts, ts),
    auditStmt(db, me.id, "create", "visit", id, { patient: patient.id }),
  ]);
  if (body.followupDate) await scheduleVisitFollowups(db, { id, patient_id: patient.id, followup_date: body.followupDate }, patient.phone);
  return c.json({ id }, 201);
});

patientRoutes.patch("/:id/visits/:visitId", requirePermission("records.vitals"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, visitSchema.omit({ appointmentId: true }));
  assertClinicalFields(c, body);
  const db = c.env.DB;
  const visit = await db
    .prepare("SELECT v.*, p.phone FROM visits v JOIN patients p ON p.id = v.patient_id WHERE v.id = ? AND v.patient_id = ?")
    .bind(c.req.param("visitId"), c.req.param("id"))
    .first<any>();
  if (!visit) throw new ApiError(404, "Visit not found");
  const map = { date: "date", complaints: "complaints", diagnosis: "diagnosis", prescription: "prescription", advice: "advice", followupDate: "followup_date" } as const;
  const sets: string[] = [];
  const values: unknown[] = [];
  const before: Record<string, unknown> = {};
  for (const [key, col] of Object.entries(map) as [keyof typeof map, string][]) {
    if (body[key] !== undefined) {
      sets.push(`${col} = ?`);
      values.push(body[key]);
      before[col] = visit[col];
    }
  }
  if (!sets.length) return c.json({ ok: true });
  sets.push("updated_by = ?", "updated_at = ?");
  values.push(me.id, nowIso());
  // Medical notes are never overwritten silently: the previous values go to the audit log.
  await db.batch([
    db.prepare(`UPDATE visits SET ${sets.join(", ")} WHERE id = ?`).bind(...values, visit.id),
    auditStmt(db, me.id, "update", "visit", visit.id, { before, after: body }),
  ]);
  if (body.followupDate !== undefined) {
    await scheduleVisitFollowups(db, { id: visit.id, patient_id: visit.patient_id, followup_date: body.followupDate }, visit.phone);
  }
  return c.json({ ok: true });
});

// ─── Vitals ────────────────────────────────────────────────────────────────

patientRoutes.post("/:id/vitals", requirePermission("records.vitals"), async (c) => {
  const me = c.get("user");
  const n = (min: number, max: number) => z.coerce.number().min(min).max(max).nullable().optional();
  const body = await readJson(
    c,
    z.object({
      visitId: z.string().nullable().optional(),
      bpSystolic: n(50, 260),
      bpDiastolic: n(30, 160),
      pulse: n(20, 250),
      spo2: n(50, 100),
      temperatureF: n(90, 110),
      weightKg: n(1, 300),
      heightCm: n(30, 250),
      sugarMgdl: n(20, 800),
      notes: z.string().max(500).nullable().optional(),
    }),
  );
  const db = c.env.DB;
  if (!(await db.prepare("SELECT 1 FROM patients WHERE id = ?").bind(c.req.param("id")).first())) throw new ApiError(404, "Patient not found");
  const id = newId("vit");
  await db.batch([
    db
      .prepare(
        `INSERT INTO vitals (id, patient_id, visit_id, recorded_at, bp_systolic, bp_diastolic, pulse, spo2, temperature_f, weight_kg, height_cm, sugar_mgdl, notes, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, c.req.param("id"), body.visitId ?? null, nowIso(), body.bpSystolic ?? null, body.bpDiastolic ?? null, body.pulse ?? null, body.spo2 ?? null, body.temperatureF ?? null, body.weightKg ?? null, body.heightCm ?? null, body.sugarMgdl ?? null, body.notes ?? null, me.id),
    auditStmt(db, me.id, "create", "vitals", id, { patient: c.req.param("id") }),
  ]);
  return c.json({ id }, 201);
});

// ─── Attachments (reports and photos in R2) ────────────────────────────────

patientRoutes.post("/:id/attachments", requirePermission("records.upload"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const patientId = c.req.param("id");
  if (!(await db.prepare("SELECT 1 FROM patients WHERE id = ?").bind(patientId).first())) throw new ApiError(404, "Patient not found");
  const len = Number(c.req.header("Content-Length") ?? 0);
  if (len > MAX_UPLOAD_BYTES + 64 * 1024) throw new ApiError(413, "File is larger than 15 MB");
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(422, "file is required");
  if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "File is larger than 15 MB");
  const ext = ALLOWED_TYPES[file.type];
  if (!ext) throw new ApiError(422, "Only JPG, PNG, WEBP, HEIC or PDF files are allowed");
  const category = String(form.get("category") ?? "other");
  if (!(ATTACHMENT_CATEGORIES as readonly string[]).includes(category)) throw new ApiError(422, "Unknown category");
  const caption = String(form.get("caption") ?? "").slice(0, 200) || null;
  const visitId = String(form.get("visitId") ?? "") || null;
  const taskId = String(form.get("taskId") ?? "") || null;
  const takenOn = String(form.get("takenOn") ?? "");

  const id = newId("att");
  const key = `patients/${patientId}/${istNow().date.slice(0, 7)}/${id}.${ext}`;
  await c.env.FILES.put(key, file.stream(), {
    httpMetadata: { contentType: file.type },
    customMetadata: { patientId, uploadedBy: me.id, category },
  });
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO attachments (id, patient_id, visit_id, task_id, category, r2_key, content_type, size_bytes, caption, taken_on, uploaded_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, patientId, visitId, taskId, category, key, file.type, file.size, caption, isDate(takenOn) ? takenOn : null, me.id, nowIso()),
      auditStmt(db, me.id, "upload", "attachment", id, { patient: patientId, category, size: file.size }),
    ]);
  } catch (err) {
    await c.env.FILES.delete(key);
    throw err;
  }
  return c.json({ id }, 201);
});

patientRoutes.get("/:id/attachments/:attId/file", requirePermission("patients.view"), async (c) => {
  const access = await assertPatientAccess(c, c.req.param("id"));
  if (access.hide.includes("reports")) throw new ApiError(403, "Reports are hidden for your account");
  const row = await c.env.DB.prepare("SELECT r2_key, content_type FROM attachments WHERE id = ? AND patient_id = ?")
    .bind(c.req.param("attId"), c.req.param("id"))
    .first<{ r2_key: string; content_type: string }>();
  if (!row) throw new ApiError(404, "File not found");
  const obj = await c.env.FILES.get(row.r2_key);
  if (!obj) throw new ApiError(404, "File missing from storage");
  return new Response(obj.body, {
    headers: {
      "Content-Type": row.content_type,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    },
  });
});

/** Files are archived, never deleted, so a mistaken tap can be undone. */
patientRoutes.patch("/:id/attachments/:attId", requirePermission("records.upload"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, z.object({ archived: z.boolean().optional(), caption: z.string().max(200).nullable().optional(), category: z.enum(ATTACHMENT_CATEGORIES).optional() }));
  const db = c.env.DB;
  const res = await db.batch([
    db
      .prepare("UPDATE attachments SET archived = COALESCE(?, archived), caption = COALESCE(?, caption), category = COALESCE(?, category) WHERE id = ? AND patient_id = ?")
      .bind(body.archived === undefined ? null : body.archived ? 1 : 0, body.caption ?? null, body.category ?? null, c.req.param("attId"), c.req.param("id")),
    auditStmt(db, me.id, "update", "attachment", c.req.param("attId"), body),
  ]);
  if (!res[0]!.meta.changes) throw new ApiError(404, "File not found");
  return c.json({ ok: true });
});
