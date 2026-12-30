/**
 * Sending a patient's file straight to Lotus Diagnostic (lab and imaging)
 * from the patient search, and a doctor seeing a walk-in straight away.
 * Mounted under /api/patients.
 *
 *   POST /:id/send-for-tests       reception, doctor or admin: tests for today's visit (or a new tests-only visit)
 *   POST /:id/walk-in-to-doctor    doctor (admin with ?as=): today's visit, straight into the doctor's cabin
 */
import { DEPARTMENTS, LAB_DEPARTMENTS, istNow, type Department } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { newId } from "../lib/crypto";
import { auditStmt, nowIso, type ServiceRow } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { createVisitNow, getAppointment, tokenLabel } from "../services/booking";
import { assertPatientAccess } from "../services/doctors";
import { itemLabel, withRates, type TaskItem } from "./workflow";

export const directTestRoutes = new Hono<AppEnv>();

const sendSchema = z.object({
  items: z
    .array(
      z.object({
        testId: z.string().max(60).optional(),
        name: z.string().trim().min(1).max(160),
        side: z.enum(["Rt", "Lt", "Both"]).optional(),
        department: z.enum(LAB_DEPARTMENTS as [Department, ...Department[]]),
      }),
    )
    .min(1, "Add at least one test")
    .max(30),
  referredBy: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
  priority: z.boolean().optional(),
});

type OpenVisit = { id: string; stage: string | null; status: string; doctor_id: string | null };

/** Today's visit that can still take more work: not closed and not billed yet. */
function openVisitToday(db: D1Database, patientId: string) {
  return db
    .prepare(
      `SELECT a.id, a.stage, a.status, a.doctor_id FROM appointments a
       WHERE a.patient_id = ? AND a.date = ? AND a.status NOT IN ('cancelled','no_show','completed') AND COALESCE(a.stage, '') != 'done'
         AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.appointment_id = a.id AND b.cancelled = 0)
       ORDER BY CASE WHEN a.stage IS NULL THEN 1 ELSE 0 END, a.created_at DESC LIMIT 1`,
    )
    .bind(patientId, istNow().date)
    .first<OpenVisit>();
}

async function loadPatient(c: { env: AppEnv["Bindings"] }, id: string) {
  const p = await c.env.DB.prepare("SELECT id, uid, name, archived, merged_into FROM patients WHERE id = ? OR uid = upper(?)").bind(id, id).first<{ id: string; uid: string; name: string; archived: number; merged_into: string | null }>();
  if (!p) throw new ApiError(404, "Patient not found");
  if (p.merged_into) throw new ApiError(409, "This record was merged into another one. Open the kept record.", "merged");
  return p;
}

const testKey = (i: { testId?: string | null; name: string; side?: string | null }) => `${i.testId || i.name.trim().toLowerCase()}|${i.side ?? ""}`;

directTestRoutes.post("/:id/send-for-tests", async (c) => {
  if (!can(c, "frontdesk.manage") && !can(c, "records.clinical")) throw new ApiError(403, "Only reception, a doctor or the admin can send a patient for tests");
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, sendSchema);
  const patient = await loadPatient(c, c.req.param("id"));
  await assertPatientAccess(c, patient.id);

  // Tests from the list take their department from the list.
  const ids = [...new Set(body.items.map((i) => i.testId).filter((x): x is string => Boolean(x)))];
  const known = new Map<string, { department: Department; name: string }>();
  if (ids.length) {
    const { results } = await db.prepare(`SELECT id, name, department FROM lab_tests WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ id: string; name: string; department: Department }>();
    for (const r of results) known.set(r.id, r);
  }
  const items = body.items.map((i) => {
    if (!i.testId) return i;
    const t = known.get(i.testId);
    if (!t) throw new ApiError(422, `Test not found: ${i.name}`);
    if (!LAB_DEPARTMENTS.includes(t.department)) throw new ApiError(422, `${t.name} is not a lab or imaging test`);
    return { ...i, department: t.department };
  });

  let visit = await openVisitToday(db, patient.id);
  let created = false;
  if (!visit) {
    const service = await db.prepare("SELECT * FROM services WHERE id = 'svc_tests'").first<ServiceRow>();
    if (!service) throw new ApiError(500, "The tests-only service is missing (migration 0013)");
    const appt = await createVisitNow(db, {
      service,
      patientId: patient.id,
      createdBy: me.id,
      status: "arrived",
      stage: "tests",
      referredBy: body.referredBy || null,
      priority: body.priority,
      complaint: body.note || null,
    });
    visit = { id: appt.id, stage: "tests", status: "arrived", doctor_id: null };
    created = true;
  }

  // Skip tests already ordered on this visit (a double tap, or the doctor already asked for it).
  const { results: existing } = await db
    .prepare("SELECT items, instructions FROM tasks WHERE appointment_id = ? AND kind = 'test' AND status != 'cancelled'")
    .bind(visit.id)
    .all<{ items: string | null }>();
  const have = new Set<string>();
  for (const t of existing) for (const i of t.items ? (JSON.parse(t.items) as TaskItem[]) : []) have.add(testKey(i));
  const skipped: string[] = [];
  const byDept = new Map<Department, TaskItem[]>();
  for (const i of items) {
    const k = testKey(i);
    if (have.has(k)) {
      skipped.push(itemLabel(i));
      continue;
    }
    have.add(k);
    const list = byDept.get(i.department) ?? [];
    list.push({ testId: i.testId, name: i.name, side: i.side });
    byDept.set(i.department, list);
  }

  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const tasks: { id: string; department: Department; title: string; items: TaskItem[] }[] = [];
  for (const [department, list] of byDept) {
    const id = newId("tsk");
    const labels = list.map(itemLabel).join(", ");
    stmts.push(
      db
        .prepare(
          `INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, items, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, 'test', ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        )
        .bind(id, visit.id, patient.id, department, DEPARTMENTS[department].en, (body.note ? `${labels} · ${body.note}` : labels).slice(0, 500), await withRates(db, list), me.id, ts, ts),
    );
    tasks.push({ id, department, title: DEPARTMENTS[department].en, items: list });
  }
  if (!created) {
    // Not with the doctor yet (or the doctor is done): the patient goes to the tests now.
    // With the doctor, under review or already in tests: just add the work.
    const moveToTests = tasks.length > 0 && ["", "arrived", "checkout", "pharmacy"].includes(visit.stage ?? "");
    // An OPD visit the doctor has not seen yet comes back to the doctor once the reports are in.
    const backToDoctor = moveToTests && ["", "arrived"].includes(visit.stage ?? "") && (await db.prepare("SELECT s.category FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.id = ?").bind(visit.id).first<{ category: string }>())?.category === "consultation";
    stmts.push(
      db
        .prepare(
          `UPDATE appointments SET referred_by = COALESCE(referred_by, ?), priority = MAX(priority, ?), updated_at = ?,
             status = CASE WHEN status IN ('booked','confirmed') THEN 'arrived' ELSE status END,
             verified_at = COALESCE(verified_at, ?), status_changed_at = CASE WHEN status IN ('booked','confirmed') THEN ? ELSE status_changed_at END
             ${moveToTests ? ", stage = 'tests', stage_at = ?" : ""}${backToDoctor ? ", return_to_doctor = 1" : ""}
           WHERE id = ?`,
        )
        .bind(body.referredBy || null, body.priority ? 1 : 0, ts, ts, ts, ...(moveToTests ? [ts] : []), visit.id),
    );
  }
  stmts.push(auditStmt(db, me.id, "send_for_tests", "appointment", visit.id, { patient: patient.id, created, tests: items.map(itemLabel), skipped, referredBy: body.referredBy, priority: body.priority }));
  // Inserting the tasks moves the /live revision, so the technicians' Tasks screen rings.
  await db.batch(stmts);
  const appt = await getAppointment(db, visit.id);
  return c.json({ appointmentId: appt.id, token: tokenLabel(appt), date: appt.date, created, tasks, skipped }, created ? 201 : 200);
});

// ─── Doctor sees a walk-in now ─────────────────────────────────────────────

directTestRoutes.post("/:id/walk-in-to-doctor", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ serviceId: z.string().max(60).optional() }));
  const as = c.req.query("as");
  let doctorId: string;
  if (me.role === "doctor") doctorId = me.id;
  else if (me.role === "admin" && (as || me.isDoctor)) doctorId = as || me.id;
  else throw new ApiError(403, "Only a doctor can take a patient into the cabin");
  const doctor = await db.prepare("SELECT u.id, u.name FROM users u JOIN doctor_profiles p ON p.user_id = u.id WHERE u.id = ? AND u.active = 1").bind(doctorId).first<{ id: string; name: string }>();
  if (!doctor) throw new ApiError(422, "Doctor not found");
  const patient = await loadPatient(c, c.req.param("id"));
  await assertPatientAccess(c, patient.id);
  const ts = nowIso();

  const open = await openVisitToday(db, patient.id);
  if (open && ["with_doctor", "review"].includes(open.stage ?? "") && (!open.doctor_id || open.doctor_id === doctorId)) {
    const a = await getAppointment(db, open.id);
    return c.json({ appointmentId: a.id, token: tokenLabel(a), created: false });
  }
  if (open && ["", "arrived", "vitals", "vitals_done", "ready"].includes(open.stage ?? "")) {
    // Already waiting today: the doctor takes them in now.
    const res = await db.batch([
      db
        .prepare(
          `UPDATE appointments SET status = 'in_consultation', stage = 'with_doctor', stage_at = ?, doctor_id = ?, sent_to_doctor_at = ?,
             verified_at = COALESCE(verified_at, ?), arrived_at = COALESCE(arrived_at, ?), status_changed_at = ?, updated_at = ?
           WHERE id = ? AND COALESCE(stage, '') = ?`,
        )
        .bind(ts, doctorId, ts, ts, ts, ts, ts, open.id, open.stage ?? ""),
      auditStmt(db, me.id, "walk_in_to_doctor", "appointment", open.id, { doctor: doctor.name, from: open.stage }),
    ]);
    if (res[0]!.meta.changes) {
      const a = await getAppointment(db, open.id);
      return c.json({ appointmentId: a.id, token: tokenLabel(a), created: false });
    }
  }

  // A new consultation for today. The doctor's own OPD service if they have one.
  const service =
    (body.serviceId ? await db.prepare("SELECT * FROM services WHERE id = ? AND active = 1").bind(body.serviceId).first<ServiceRow>() : null) ??
    (await db.prepare("SELECT * FROM services WHERE doctor_id = ? AND category = 'consultation' AND active = 1 ORDER BY sort_order LIMIT 1").bind(doctorId).first<ServiceRow>()) ??
    (await db.prepare("SELECT * FROM services WHERE category = 'consultation' AND active = 1 ORDER BY sort_order LIMIT 1").first<ServiceRow>());
  if (!service) throw new ApiError(422, "No consultation service is set up");
  const appt = await createVisitNow(db, { service, patientId: patient.id, createdBy: me.id, status: "in_consultation", stage: "with_doctor", doctorId });
  await auditStmt(db, me.id, "walk_in_to_doctor", "appointment", appt.id, { doctor: doctor.name, created: true }).run();
  return c.json({ appointmentId: appt.id, token: tokenLabel(appt), created: true }, 201);
});
