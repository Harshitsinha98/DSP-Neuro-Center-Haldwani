import { GENDERS, isDate, istNow, normalizeIndianMobile } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { newId, randomToken } from "../lib/crypto";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { APPOINTMENT_SELECT, nextPatientUid, tokenLabel, type AppointmentView } from "../services/booking";
import { VISIT_DOCTOR_SQL, accessFor, assertPatientAccess } from "../services/doctors";
import { scheduleVisitFollowups } from "../services/notifications";
import { directTestRoutes } from "./directTests";

export const patientRoutes = new Hono<AppEnv>();
/** Attachment actions addressed by the file id alone (mounted at /api/attachments). */
export const attachmentRoutes = new Hono<AppEnv>();

const isUniqueViolation = (err: unknown) => err instanceof Error && /UNIQUE constraint failed/i.test(err.message);

const ATTACHMENT_CATEGORIES = ["xray", "ncv_emg_eeg", "mri_ct", "lab", "prescription", "receipt", "photo", "other"] as const;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

/** File type from its first bytes (magic numbers), or null when it isn't one we accept. */
function sniffType(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && ascii(1, 8) === "PNG\r\n\x1a\n") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 5) === "%PDF-") return "application/pdf";
  // HEIC/HEIF (iPhone photos): an ISO box "ftyp" with a HEIF brand.
  if (ascii(4, 8) === "ftyp" && ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(ascii(8, 12))) return "image/heic";
  return null;
}

/** Ids sent with a write must belong to the same patient, so a record can't be attached to someone else's visit. */
async function assertBelongs(db: D1Database, patientId: string, ids: { visitId?: string | null; taskId?: string | null; appointmentId?: string | null }) {
  const checks: [string | null | undefined, string, string][] = [
    [ids.visitId, "visits", "Visit"],
    [ids.taskId, "tasks", "Task"],
    [ids.appointmentId, "appointments", "Visit"],
  ];
  for (const [id, table, label] of checks) {
    if (!id) continue;
    const ok = await db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND patient_id = ?`).bind(id, patientId).first();
    if (!ok) throw new ApiError(422, `${label} does not belong to this patient`);
  }
}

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

/**
 * Existing patients on a mobile number, with their bookings today, so staff
 * pick the right record instead of creating a duplicate while they type.
 */
patientRoutes.get("/by-phone", requirePermission("patients.view"), async (c) => {
  const phone = normalizeIndianMobile(c.req.query("phone") ?? "");
  if (!phone) return c.json({ patients: [] });
  const access = await accessFor(c);
  if (access.hide.includes("contact") || access.scope === "assigned") return c.json({ patients: [] });
  const db = c.env.DB;
  const { results: patients } = await db
    .prepare("SELECT id, uid, name, phone, age, gender, updated_at FROM patients WHERE phone = ? AND archived = 0 ORDER BY updated_at DESC LIMIT 20")
    .bind(phone)
    .all<{ id: string }>();
  if (!patients.length) return c.json({ patients: [] });
  const { results: appts } = await db
    .prepare(
      `${APPOINTMENT_SELECT} WHERE a.patient_id IN (${patients.map(() => "?").join(",")}) AND a.date = ? AND a.status NOT IN ('cancelled','no_show') ORDER BY a.slot_start`,
    )
    .bind(...patients.map((p) => p.id), istNow().date)
    .all<AppointmentView>();
  return c.json({
    patients: patients.map((p) => ({
      ...p,
      today: appts.filter((a) => a.patient_id === p.id).map((a) => ({ id: a.id, token: tokenLabel(a), service_id: a.service_id, service_name_en: a.service_name_en, slot_start: a.slot_start, status: a.status })),
    })),
  });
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
  // Same phone and same name (any case) is the same person: open that record instead.
  const same = await db
    .prepare("SELECT id, uid FROM patients WHERE phone = ? AND lower(trim(name)) = lower(trim(?)) AND archived = 0 AND merged_into IS NULL LIMIT 1")
    .bind(phone, body.name)
    .first<{ id: string; uid: string }>();
  if (same) throw new ApiError(409, `${body.name} is already registered on this number (${same.uid})`, "duplicate");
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
  const me = c.get("user");
  // A merged duplicate: the portal opens the kept record instead.
  if (patient.merged_into) {
    const kept = await db.prepare("SELECT id, uid, name FROM patients WHERE id = ?").bind(patient.merged_into).first<{ id: string; uid: string; name: string }>();
    return c.json({ mergedInto: kept, patient: { id: patient.id, uid: patient.uid, name: patient.name, merged_into: patient.merged_into } });
  }
  const access = await assertPatientAccess(c, patient.id);
  // Read audit: one row each time a staff member opens the file (lists and search are not logged).
  await auditStmt(db, me.id, "view", "patient", patient.id).run();
  // The admin can see archived files (to restore one archived by mistake).
  const withArchived = me.role === "admin" && c.req.query("archived") === "1";
  const [visits, vitals, attachments, appts, tasks, bills, rxs] = await Promise.all([
    db.prepare("SELECT * FROM visits WHERE patient_id = ? ORDER BY date DESC, created_at DESC LIMIT 100").bind(patient.id).all(),
    db.prepare("SELECT * FROM vitals WHERE patient_id = ? ORDER BY recorded_at DESC LIMIT 100").bind(patient.id).all(),
    db
      .prepare(`SELECT id, visit_id, task_id, category, content_type, size_bytes, caption, taken_on, created_at, uploaded_by, archived, shared_at FROM attachments WHERE patient_id = ?${withArchived ? "" : " AND archived = 0"} ORDER BY created_at DESC`)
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
  let res: D1Result[];
  try {
    res = await db.batch([
      db.prepare(`UPDATE patients SET ${sets.join(", ")} WHERE id = ?`).bind(...values, id),
      auditStmt(db, me.id, "update", "patient", id, body),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ApiError(409, "Another patient with this name is already registered on this number. Merge the two records instead.", "duplicate");
    throw err;
  }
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
  await assertPatientAccess(c, patient.id);
  await assertBelongs(db, patient.id, { appointmentId: body.appointmentId });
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
  await assertPatientAccess(c, c.req.param("id"));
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
  await assertPatientAccess(c, c.req.param("id"));
  await assertBelongs(db, c.req.param("id"), { visitId: body.visitId });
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
  await assertPatientAccess(c, patientId);
  const len = Number(c.req.header("Content-Length") ?? 0);
  if (len > MAX_UPLOAD_BYTES + 64 * 1024) throw new ApiError(413, "File is larger than 15 MB");
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(422, "file is required");
  if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "File is larger than 15 MB");
  // The browser's type is only a hint: the file's first bytes decide what it is.
  const type = sniffType(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  const ext = type ? ALLOWED_TYPES[type] : undefined;
  if (!type || !ext) throw new ApiError(422, "Only JPG, PNG, WEBP, HEIC or PDF files are allowed");
  const category = String(form.get("category") ?? "other");
  if (!(ATTACHMENT_CATEGORIES as readonly string[]).includes(category)) throw new ApiError(422, "Unknown category");
  const caption = String(form.get("caption") ?? "").slice(0, 200) || null;
  const visitId = String(form.get("visitId") ?? "") || null;
  const taskId = String(form.get("taskId") ?? "") || null;
  const takenOn = String(form.get("takenOn") ?? "");
  await assertBelongs(db, patientId, { visitId, taskId });

  const id = newId("att");
  const key = `patients/${patientId}/${istNow().date.slice(0, 7)}/${id}.${ext}`;
  await c.env.FILES.put(key, file.stream(), {
    httpMetadata: { contentType: type },
    customMetadata: { patientId, uploadedBy: me.id, category },
  });
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO attachments (id, patient_id, visit_id, task_id, category, r2_key, content_type, size_bytes, caption, taken_on, uploaded_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, patientId, visitId, taskId, category, key, type, file.size, caption, isDate(takenOn) ? takenOn : null, me.id, nowIso()),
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
  const row = await c.env.DB.prepare("SELECT r2_key, content_type, archived FROM attachments WHERE id = ? AND patient_id = ?")
    .bind(c.req.param("attId"), c.req.param("id"))
    .first<{ r2_key: string; content_type: string; archived: number }>();
  // Archived files stay in storage for the admin only.
  if (!row || (row.archived && c.get("user").role !== "admin")) throw new ApiError(404, "File not found");
  const obj = await c.env.FILES.get(row.r2_key);
  if (!obj) throw new ApiError(404, "File missing from storage");
  await auditStmt(c.env.DB, c.get("user").id, "download", "attachment", c.req.param("attId"), { patient: c.req.param("id") }).run();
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
  if (body.archived === false && me.role !== "admin") throw new ApiError(403, "Only the admin can restore an archived file");
  await assertPatientAccess(c, c.req.param("id"));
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

// ─── Sharing a report with the patient on WhatsApp ─────────────────────────

/** How long a shared report link keeps working. Sharing again renews it. */
export const SHARE_DAYS = 180; // same as prescription and bill links

attachmentRoutes.post("/:id/share", requirePermission("patients.view"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const att = await db
    .prepare("SELECT a.id, a.patient_id, a.archived, a.share_token, a.shared_at, a.category, p.name, p.phone FROM attachments a JOIN patients p ON p.id = a.patient_id WHERE a.id = ?")
    .bind(c.req.param("id"))
    .first<{ id: string; patient_id: string; archived: number; share_token: string | null; shared_at: string | null; category: string; name: string; phone: string }>();
  if (!att) throw new ApiError(404, "File not found");
  const access = await assertPatientAccess(c, att.patient_id);
  if (access.hide.includes("reports")) throw new ApiError(403, "Reports are hidden for your account");
  if (att.archived) throw new ApiError(409, "This file is archived. Restore it before sharing.");
  const ts = nowIso();
  const expired = att.shared_at && Date.now() - new Date(att.shared_at).getTime() > SHARE_DAYS * 86_400_000;
  if (!att.share_token) {
    // Conditional, so two quick taps end up with the same link.
    await db.prepare("UPDATE attachments SET share_token = ?, shared_at = ? WHERE id = ? AND share_token IS NULL").bind(randomToken(18), ts, att.id).run();
  } else if (!att.shared_at || expired) {
    await db.prepare("UPDATE attachments SET shared_at = ? WHERE id = ?").bind(ts, att.id).run();
  }
  const row = await db.prepare("SELECT share_token, shared_at FROM attachments WHERE id = ?").bind(att.id).first<{ share_token: string; shared_at: string }>();
  await auditStmt(db, me.id, "share", "attachment", att.id, { patient: att.patient_id }).run();
  const url = `${c.env.PUBLIC_SITE_URL}/api/public/files/${att.id}?t=${row!.share_token}`;
  const first = att.name.trim().split(/\s+/)[0] ?? "";
  const text = `नमस्ते ${first}, DSP Neuro Center से आपकी रिपोर्ट: ${url}\nYour report from DSP Neuro Center. यह लिंक ${SHARE_DAYS} दिन तक खुलेगा।`;
  const phone = access.hide.includes("contact") ? null : att.phone;
  return c.json({ url, sharedAt: row!.shared_at, phone, text, waUrl: `https://wa.me/${phone ?? ""}?text=${encodeURIComponent(text)}` });
});

// ─── Merging duplicate records (admin) ─────────────────────────────────────

/** Tables that point at a patient. Found from the schema, so tables added later are moved too. */
async function patientTables(db: D1Database): Promise<string[]> {
  const known = ["appointments", "visits", "vitals", "attachments", "notifications", "tasks", "bills", "payments", "prescriptions", "pharmacy_sales", "lab_invoices"];
  const { results } = await db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE '%patient_id%'").all<{ name: string; sql: string }>();
  const found = results
    .filter((t) => /^[a-z][a-z0-9_]*$/.test(t.name) && t.name !== "patients" && !t.name.startsWith("_cf") && !t.name.startsWith("d1_") && !t.name.startsWith("sqlite_"))
    .filter((t) => /(^|[\s,(])patient_id\s+(TEXT|INTEGER)/i.test(t.sql))
    .map((t) => t.name);
  return [...new Set([...known.filter((k) => found.includes(k)), ...found])];
}

patientRoutes.post("/:id/merge", requirePermission("patients.manage"), async (c) => {
  const me = c.get("user");
  if (me.role !== "admin") throw new ApiError(403, "Only the admin can merge patient records");
  const body = await readJson(c, z.object({ intoId: z.string().min(3).max(60) }));
  const db = c.env.DB;
  type P = { id: string; uid: string; name: string; phone: string; age: number | null; gender: string | null; address: string | null; whatsapp_opt_in: number; whatsapp_opt_in_at: string | null; archived: number; merged_into: string | null };
  const load = (id: string) => db.prepare("SELECT id, uid, name, phone, age, gender, address, whatsapp_opt_in, whatsapp_opt_in_at, archived, merged_into FROM patients WHERE id = ? OR uid = upper(?)").bind(id, id).first<P>();
  const [from, into] = await Promise.all([load(c.req.param("id")), load(body.intoId)]);
  if (!from || !into) throw new ApiError(404, "Patient not found");
  if (from.id === into.id) throw new ApiError(422, "Choose a different record to merge into");
  if (from.merged_into) throw new ApiError(409, "This record was already merged");
  if (into.merged_into || into.archived) throw new ApiError(409, "The record to keep is archived or merged. Choose the active record.");

  const tables = await patientTables(db);
  const ts = nowIso();
  const stmts = tables.map((t) => db.prepare(`UPDATE ${t} SET patient_id = ? WHERE patient_id = ?`).bind(into.id, from.id));
  stmts.push(
    // Records merged into the old one earlier now point at the kept one.
    db.prepare("UPDATE patients SET merged_into = ? WHERE merged_into = ?").bind(into.id, from.id),
    // The kept record takes details it was missing; nothing it already has is overwritten.
    db
      .prepare(
        `UPDATE patients SET age = COALESCE(age, ?), gender = COALESCE(gender, ?), address = COALESCE(address, ?),
           whatsapp_opt_in = MAX(whatsapp_opt_in, ?), whatsapp_opt_in_at = COALESCE(whatsapp_opt_in_at, ?), updated_at = ? WHERE id = ?`,
      )
      .bind(from.age, from.gender, from.address, from.whatsapp_opt_in, from.whatsapp_opt_in_at, ts, into.id),
    db.prepare("UPDATE patients SET merged_into = ?, archived = 1, updated_at = ? WHERE id = ? AND merged_into IS NULL").bind(into.id, ts, from.id),
  );
  const res = await db.batch([...stmts, auditStmt(db, me.id, "merge", "patient", from.id, { into: into.id, fromUid: from.uid, intoUid: into.uid })]);
  const moved = Object.fromEntries(tables.map((t, i) => [t, res[i]!.meta.changes ?? 0]).filter(([, n]) => Number(n) > 0));
  await auditStmt(db, me.id, "merged_into", "patient", into.id, { from: from.id, moved }).run();
  return c.json({ ok: true, keptId: into.id, keptUid: into.uid, moved });
});

patientRoutes.route("/", directTestRoutes);
