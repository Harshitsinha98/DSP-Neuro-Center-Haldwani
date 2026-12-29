/**
 * In-clinic workflow: front desk board, staff tasks, doctor's attending screen
 * and the "call assistant" buzzer. See packages/shared/src/workflow.ts for the
 * stage diagram.
 */
import {
  BUZZ_PRESETS,
  DEPARTMENT_KEYS,
  DEPARTMENTS,
  ORDERABLE,
  STAFF_TYPE_DEPARTMENTS,
  isDate,
  istNow,
  type Department,
  type Stage,
} from "@dsp/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv, AuthUser } from "../env";
import { can, requirePermission } from "../lib/auth";
import { newId } from "../lib/crypto";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { APPOINTMENT_SELECT, tokenLabel, type AppointmentView } from "../services/booking";
import { VISIT_DOCTOR_SQL, getProfile } from "../services/doctors";
import { notifyTurnSoon, scheduleVisitFollowups } from "../services/notifications";
import { maybeSendPrescriptions, rxSendState, sendVisitPrescriptions } from "../services/rxsend";

export const workflowRoutes = new Hono<AppEnv>();

/** One test on a department task. Amount is filled in by the department. */
const taskItem = z.object({ testId: z.string().max(60).optional(), name: z.string().trim().min(1).max(160), side: z.enum(["Rt", "Lt", "Both"]).optional(), amount: z.number().int().min(0).max(1_000_000).nullable().optional() });
export type TaskItem = z.infer<typeof taskItem>;
const orderList = z
  .array(z.object({ department: z.enum(ORDERABLE as [Department, ...Department[]]), instructions: z.string().max(500).optional(), items: z.array(taskItem).max(30).optional() }))
  .max(12);
/** "X-ray Knee AP/Lat (Rt)" */
export const itemLabel = (i: { name: string; side?: string | null }) => (i.side ? `${i.name} (${i.side})` : i.name);
/** Items with the rate (or last amount used) filled in as a suggestion. */
async function withRates(db: D1Database, items?: TaskItem[]) {
  if (!items?.length) return null;
  const ids = items.map((i) => i.testId).filter((x): x is string => Boolean(x));
  const rates = new Map<string, number | null>();
  if (ids.length) {
    const { results } = await db.prepare(`SELECT id, COALESCE(rate, last_amount) AS r FROM lab_tests WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ id: string; r: number | null }>();
    for (const r of results) rates.set(r.id, r.r);
  }
  return JSON.stringify(items.map((i) => ({ ...i, amount: i.amount ?? (i.testId ? rates.get(i.testId) ?? null : null) })));
}

type Row = AppointmentView & { stage: Stage | null; stage_at: string | null; return_to_doctor: number; sent_to_doctor_at: string | null };
const BOARD_SELECT = APPOINTMENT_SELECT.replace(
  "a.verified_at, a.created_at, a.updated_at",
  `a.verified_at, a.created_at, a.updated_at, a.stage, a.stage_at, a.return_to_doctor, a.sent_to_doctor_at,
   (SELECT COALESCE(SUM(amount), 0) FROM payments y WHERE y.appointment_id = a.id AND y.status = 'paid') AS paid_online,
   (SELECT id FROM prescriptions r WHERE r.appointment_id = a.id AND r.status = 'final' ORDER BY r.signed_at LIMIT 1) AS rx_id,
   (SELECT group_concat(id) FROM prescriptions r WHERE r.appointment_id = a.id AND r.status = 'final') AS rx_ids,
   (SELECT COUNT(*) FROM prescriptions r WHERE r.appointment_id = a.id AND r.status = 'draft') AS rx_drafts,
   (SELECT COUNT(*) FROM prescriptions r WHERE r.appointment_id = a.id AND r.status = 'final' AND r.wa_mode != 'off' AND r.version > r.wa_sent_version) AS rx_unsent,
   (SELECT status FROM notifications n WHERE n.kind = 'prescription_ready' AND n.appointment_id = a.id) AS rx_wa_status,
   (SELECT last_error FROM notifications n WHERE n.kind = 'prescription_ready' AND n.appointment_id = a.id) AS rx_wa_error`,
);

type Task = {
  id: string;
  appointment_id: string;
  patient_id: string;
  kind: string;
  department: Department;
  title: string;
  instructions: string | null;
  assigned_to: string | null;
  status: string;
  result_note: string | null;
  amount: number | null;
  created_at: string;
  started_at: string | null;
  done_at: string | null;
  done_by: string | null;
  verified_at: string | null;
};

async function myDepartments(c: Context<AppEnv>): Promise<Department[]> {
  const user = c.get("user");
  const row = await c.env.DB.prepare("SELECT departments FROM users WHERE id = ?").bind(user.id).first<{ departments: string }>();
  const list = JSON.parse(row?.departments || "[]") as Department[];
  // Doctors and admins only get department work if they were explicitly given a department.
  const deps = user.role !== "staff" ? list : list.length ? list : (STAFF_TYPE_DEPARTMENTS[user.staffType ?? ""] ?? []);
  return can(c, "frontdesk.manage") && user.role !== "doctor" && !deps.includes("reception") ? [...deps, "reception"] : deps;
}

async function loadVisit(db: D1Database, id: string): Promise<Row> {
  const row = await db.prepare(`${BOARD_SELECT} WHERE a.id = ?`).bind(id).first<Row>();
  if (!row) throw new ApiError(404, "Visit not found");
  return row;
}

function view(a: Row, tasks: Task[]) {
  const { manage_token: _s, ...rest } = a;
  return { ...rest, token: tokenLabel(a), tasks: tasks.filter((t) => t.appointment_id === a.id) };
}

function setStage(db: D1Database, id: string, stage: Stage, extra = "") {
  const ts = nowIso();
  return db.prepare(`UPDATE appointments SET stage = ?, stage_at = ?, updated_at = ?${extra} WHERE id = ?`).bind(stage, ts, ts, id);
}

/**
 * Work out where the patient goes next once department work changes:
 * open tests keep them in "tests"; then back to the doctor if asked, else the
 * pharmacy (waiting pharmacy tasks open up), else checkout.
 */
export async function advance(db: D1Database, apptId: string) {
  const a = await loadVisit(db, apptId);
  if (!a.stage || ["arrived", "vitals", "vitals_done", "ready", "with_doctor", "done"].includes(a.stage)) return;
  const { results: tasks } = await db.prepare("SELECT * FROM tasks WHERE appointment_id = ? AND kind != 'vitals'").bind(apptId).all<Task>();
  const open = (t: Task) => ["waiting", "pending", "in_progress"].includes(t.status);
  const tests = tasks.filter((t) => t.kind === "test" || t.kind === "consult");
  const pharmacy = tasks.filter((t) => t.kind === "pharmacy");
  if (tests.some(open)) return a.stage === "tests" ? undefined : setStage(db, apptId, "tests").run();
  if (a.return_to_doctor && a.stage === "tests") {
    return setStage(db, apptId, "review", ", return_to_doctor = 0").run();
  }
  if (a.stage === "review") return;
  if (pharmacy.some(open)) {
    await db.prepare("UPDATE tasks SET status = 'pending', updated_at = ? WHERE appointment_id = ? AND kind = 'pharmacy' AND status = 'waiting'").bind(nowIso(), apptId).run();
    return a.stage === "pharmacy" ? undefined : setStage(db, apptId, "pharmacy").run();
  }
  if (a.stage !== "checkout") await setStage(db, apptId, "checkout").run();
}

// ─── Live updates (polled every few seconds) ───────────────────────────────

workflowRoutes.get("/live", async (c) => {
  const db = c.env.DB;
  const today = istNow().date;
  const deps = await myDepartments(c);
  const user = c.get("user");
  // Doctors make the calls; they don't receive the reception buzzer.
  // (including an admin who is also a doctor, so one doctor's buzz doesn't ring in another's cabin).
  const isDoctor = user.role === "doctor" || Boolean(await db.prepare("SELECT 1 FROM doctor_profiles WHERE user_id = ?").bind(user.id).first());
  const buzzDeps = isDoctor ? [] : deps;
  const desk = can(c, "frontdesk.manage") && user.role !== "doctor";
  const [appt, task, buzz, open, prints] = await Promise.all([
    db.prepare("SELECT MAX(updated_at) AS m FROM appointments WHERE date = ?").bind(today).first<{ m: string | null }>(),
    db.prepare("SELECT MAX(updated_at) AS m FROM tasks WHERE created_at >= ?").bind(`${today.slice(0, 8)}01`).first<{ m: string | null }>(),
    db
      .prepare(
        `SELECT b.id, b.message, b.created_at, b.appointment_id, u.name AS from_name FROM buzzes b JOIN users u ON u.id = b.from_user
         WHERE b.acked_at IS NULL AND b.from_user != ? AND b.target IN (${buzzDeps.map(() => "?").join(",") || "''"}) AND b.created_at > ? ORDER BY b.created_at`,
      )
      .bind(user.id, ...buzzDeps, new Date(Date.now() - 30 * 60_000).toISOString())
      .all(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM tasks WHERE status IN ('pending','in_progress') AND kind != 'note' AND (assigned_to = ? OR (assigned_to IS NULL AND department IN (${deps.map(() => "?").join(",") || "''"})))`,
      )
      .bind(user.id, ...deps)
      .first<{ n: number }>(),
    desk
      ? db
          .prepare(
            `SELECT j.id, j.prescription_id, j.created_at, p.name AS patient_name, r.number FROM print_jobs j JOIN prescriptions r ON r.id = j.prescription_id JOIN patients p ON p.id = r.patient_id
             WHERE j.printed_at IS NULL AND j.created_at > ? ORDER BY j.created_at`,
          )
          .bind(new Date(Date.now() - 4 * 3600_000).toISOString())
          .all()
      : Promise.resolve({ results: [] as unknown[] }),
  ]);
  return c.json({
    prints: prints.results,
    rev: `${appt?.m ?? ""}|${task?.m ?? ""}|${buzz.results.length}|${prints.results.length}`,
    buzzes: buzz.results,
    myOpenTasks: open?.n ?? 0,
    departments: deps,
  });
});

// ─── Board ─────────────────────────────────────────────────────────────────

workflowRoutes.get("/board", requirePermission("bookings.view"), async (c) => {
  const db = c.env.DB;
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const me = c.get("user");
  // Doctors who don't run the desk only ever get their own patients.
  // The clinic's own doctors (doctor profile + full rights) share general OPD. The IT admin is not a doctor.
  const pool = me.isDoctor && can(c, "frontdesk.manage");
  const mine = c.req.query("mine") === "1" || (me.role === "doctor" && !pool);
  // Mine = assigned to me, referred to me, or (for the clinic's own doctors) general OPD not tied to anyone.
  const filter = mine
    ? ` AND (COALESCE(a.doctor_id, s.doctor_id) = ? OR EXISTS (SELECT 1 FROM tasks k WHERE k.appointment_id = a.id AND k.kind = 'consult' AND k.assigned_to = ?)${pool ? " OR COALESCE(a.doctor_id, s.doctor_id) IS NULL" : ""})`
    : "";
  const [{ results: rows }, { results: tasks }] = await Promise.all([
    db.prepare(`${BOARD_SELECT} WHERE a.date = ? AND a.status != 'cancelled'${filter} ORDER BY a.slot_start, a.token_no`).bind(date, ...(mine ? [me.id, me.id] : [])).all<Row>(),
    db.prepare("SELECT t.* FROM tasks t JOIN appointments a ON a.id = t.appointment_id WHERE a.date = ? ORDER BY t.created_at").bind(date).all<Task>(),
  ]);
  const { results: names } = await db.prepare("SELECT id, name FROM users").all<{ id: string; name: string }>();
  const nameOf = Object.fromEntries(names.map((u) => [u.id, u.name]));
  const withNames = tasks.map((t) => ({ ...t, assigned_name: t.assigned_to ? nameOf[t.assigned_to] ?? null : null, done_name: t.done_by ? nameOf[t.done_by] ?? null : null }));
  return c.json({ date, visits: rows.map((r) => view(r, withNames as Task[])) });
});

/** People who can be given work, grouped by department. */
workflowRoutes.get("/team", requirePermission("bookings.view"), async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, name, role, staff_type, departments FROM users WHERE active = 1 ORDER BY name").all<{ id: string; name: string; role: string; staff_type: string | null; departments: string }>();
  return c.json({
    team: results.map((u) => {
      const list = JSON.parse(u.departments || "[]") as Department[];
      return { id: u.id, name: u.name, role: u.role, staffType: u.staff_type, departments: u.role === "staff" ? (list.length ? list : STAFF_TYPE_DEPARTMENTS[u.staff_type ?? ""] ?? []) : list };
    }),
  });
});

// ─── Front desk actions ────────────────────────────────────────────────────

const desk = requirePermission("frontdesk.manage");

workflowRoutes.post("/visits/:id/arrive", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const a = await loadVisit(db, c.req.param("id"));
  if (!["booked", "confirmed", "no_show", "arrived"].includes(a.status)) throw new ApiError(409, `This booking is ${a.status}`);
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE appointments SET status = 'arrived', verified_at = COALESCE(verified_at, ?), stage = 'arrived', stage_at = ?, status_changed_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, ts, ts, a.id),
    auditStmt(db, me.id, "arrive", "appointment", a.id),
  ]);
  return c.json({ ok: true });
});

workflowRoutes.post("/visits/:id/allocate", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ userId: z.string(), instructions: z.string().max(500).optional() }));
  const a = await loadVisit(db, c.req.param("id"));
  if (!["arrived", "vitals"].includes(a.stage ?? "")) throw new ApiError(409, "Vitals can be allocated after the patient has arrived");
  const staff = await db.prepare("SELECT id, name FROM users WHERE id = ? AND active = 1").bind(body.userId).first<{ id: string; name: string }>();
  if (!staff) throw new ApiError(404, "Staff member not found");
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE appointment_id = ? AND kind = 'vitals' AND status IN ('pending','in_progress')").bind(ts, a.id),
    db
      .prepare(
        `INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, assigned_to, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'vitals', 'triage', ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .bind(newId("tsk"), a.id, a.patient_id, "Collect vitals and upload old reports", body.instructions ?? null, staff.id, me.id, ts, ts),
    setStage(db, a.id, "vitals"),
    auditStmt(db, me.id, "allocate", "appointment", a.id, { to: staff.name }),
  ]);
  return c.json({ ok: true });
});

workflowRoutes.post("/visits/:id/verify", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const a = await loadVisit(db, c.req.param("id"));
  if (!["vitals_done", "arrived", "vitals"].includes(a.stage ?? "")) throw new ApiError(409, "Nothing to verify for this patient");
  // Vitals for this visit: anything recorded in the last 12 hours.
  const since = new Date(Date.now() - 12 * 3600_000).toISOString();
  const vit = await db.prepare("SELECT COUNT(*) AS n FROM vitals WHERE patient_id = ? AND recorded_at >= ?").bind(a.patient_id, since).first<{ n: number }>();
  if (!vit?.n) throw new ApiError(409, "No vitals recorded for this visit yet. Allocate a staff member or enter vitals first.");
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE tasks SET status = 'verified', verified_at = ?, verified_by = ?, updated_at = ? WHERE appointment_id = ? AND kind = 'vitals' AND status IN ('done','pending','in_progress')").bind(ts, me.id, ts, a.id),
    setStage(db, a.id, "ready"),
    auditStmt(db, me.id, "verify_vitals", "appointment", a.id),
  ]);
  return c.json({ ok: true });
});

workflowRoutes.post("/visits/:id/send-to-doctor", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const a = await loadVisit(db, c.req.param("id"));
  if (!["ready", "review"].includes(a.stage ?? "")) throw new ApiError(409, "Verify the vitals before sending the patient to the doctor");
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE appointments SET status = 'in_consultation', sent_to_doctor_at = ?, status_changed_at = ? WHERE id = ?").bind(ts, ts, a.id),
    setStage(db, a.id, "with_doctor"),
    auditStmt(db, me.id, "send_to_doctor", "appointment", a.id),
  ]);
  await notifyTurnSoon(c.env, c.executionCtx, a.date);
  return c.json({ ok: true });
});

workflowRoutes.post("/visits/:id/route", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ department: z.enum(ORDERABLE as [Department, ...Department[]]).optional(), doctorId: z.string().optional(), instructions: z.string().max(500).optional(), items: z.array(taskItem).max(30).optional() }));
  const a = await loadVisit(db, c.req.param("id"));
  if (!a.stage || a.stage === "done") throw new ApiError(409, "This visit is closed");
  if (body.doctorId) {
    const d = await db.prepare("SELECT u.name FROM users u JOIN doctor_profiles p ON p.user_id = u.id WHERE u.id = ? AND u.active = 1").bind(body.doctorId).first<{ name: string }>();
    if (!d) throw new ApiError(422, "Doctor not found");
    const ts0 = nowIso();
    await db.batch([
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, assigned_to, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'consult', 'consult', ?, ?, ?, 'pending', ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, d.name, body.instructions ?? null, body.doctorId, me.id, ts0, ts0),
      auditStmt(db, me.id, "route_doctor", "appointment", a.id, body),
    ]);
    if (["checkout", "pharmacy", "tests"].includes(a.stage)) await setStage(db, a.id, "tests").run();
    return c.json({ ok: true });
  }
  if (!body.department) throw new ApiError(422, "Choose a department or a doctor");
  const department = body.department;
  const kind = department === "pharmacy" ? "pharmacy" : "test";
  const ts = nowIso();
  await db.batch([
    db
      .prepare(
        `INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, items, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .bind(newId("tsk"), a.id, a.patient_id, kind, department, DEPARTMENTS[department].en, body.instructions ?? (body.items?.length ? body.items.map(itemLabel).join(", ") : null), kind === "test" ? await withRates(db, body.items) : null, me.id, ts, ts),
    auditStmt(db, me.id, "route", "appointment", a.id, body),
  ]);
  if (["checkout", "tests", "pharmacy"].includes(a.stage)) {
    if (kind === "test") await setStage(db, a.id, "tests").run();
    else await advance(db, a.id);
  }
  return c.json({ ok: true });
});

workflowRoutes.post("/visits/:id/complete", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ force: z.boolean().default(false) }));
  const a = await loadVisit(db, c.req.param("id"));
  const open = await db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE appointment_id = ? AND status IN ('waiting','pending','in_progress') AND kind != 'note'").bind(a.id).first<{ n: number }>();
  if ((open?.n ?? 0) > 0 && !body.force) throw new ApiError(409, `${open!.n} department task(s) are still open`, "open_tasks");
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE appointment_id = ? AND status IN ('waiting','pending','in_progress')").bind(ts, a.id),
    db.prepare("UPDATE appointments SET status = 'completed', status_changed_at = ? WHERE id = ?").bind(ts, a.id),
    setStage(db, a.id, "done"),
    auditStmt(db, me.id, "complete_visit", "appointment", a.id, { forced: body.force }),
  ]);
  await maybeSendPrescriptions(c.env, c.executionCtx, a.id);
  return c.json({ ok: true });
});

// ─── Doctor ────────────────────────────────────────────────────────────────

workflowRoutes.post("/visits/:id/finish", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(
    c,
    z.object({
      orders: orderList,
      noteForReception: z.string().max(1000).optional(),
      diagnosis: z.string().max(4000).optional(),
      advice: z.string().max(4000).optional(),
      followupDate: z.string().refine(isDate).nullable().optional(),
      returnToDoctor: z.boolean().default(false),
      consults: z.array(z.object({ doctorId: z.string().min(3), note: z.string().max(500).optional() })).max(5).default([]),
    }),
  );
  const a = await loadVisit(db, c.req.param("id"));
  if (!["with_doctor", "review"].includes(a.stage ?? "")) throw new ApiError(409, "This patient is not with the doctor");
  if (me.role === "doctor" && (a.assigned_doctor_id ? a.assigned_doctor_id !== me.id : false) && !can(c, "frontdesk.manage")) throw new ApiError(403, "This patient is with another doctor");
  for (const k of body.consults) {
    const d = await db.prepare("SELECT u.name FROM users u JOIN doctor_profiles p ON p.user_id = u.id WHERE u.id = ? AND u.active = 1").bind(k.doctorId).first<{ name: string }>();
    if (!d || k.doctorId === me.id) throw new ApiError(422, "Choose another active doctor to refer to");
    const already = await db.prepare("SELECT 1 FROM tasks WHERE appointment_id = ? AND kind = 'consult' AND assigned_to = ? AND status IN ('waiting','pending','in_progress')").bind(a.id, k.doctorId).first();
    if (already) continue;
    const ts0 = nowIso();
    await db
      .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, assigned_to, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'consult', 'consult', ?, ?, ?, 'pending', ?, ?, ?)`)
      .bind(newId("tsk"), a.id, a.patient_id, d.name, k.note?.trim() || null, k.doctorId, me.id, ts0, ts0)
      .run();
  }
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const tests = body.orders.filter((o) => o.department !== "pharmacy");
  const pharmacy = body.orders.filter((o) => o.department === "pharmacy");
  for (const o of tests) {
    stmts.push(
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, items, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'test', ?, ?, ?, ?, 'pending', ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, o.department, DEPARTMENTS[o.department].en, o.instructions ?? (o.items?.length ? o.items.map(itemLabel).join(", ") : null), await withRates(db, o.items), me.id, ts, ts),
    );
  }
  for (const o of pharmacy) {
    stmts.push(
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'pharmacy', 'pharmacy', 'Give medicines as prescribed', ?, ?, ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, o.instructions ?? null, tests.length || body.consults.length ? "waiting" : "pending", me.id, ts, ts),
    );
  }
  if (body.noteForReception?.trim()) {
    stmts.push(
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'note', 'reception', 'Note from doctor', ?, 'pending', ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, body.noteForReception.trim(), me.id, ts, ts),
    );
  }

  // One clinical note per visit; the physical prescription is photographed into the record.
  const existing = await db.prepare("SELECT id FROM visits WHERE appointment_id = ?").bind(a.id).first<{ id: string }>();
  const visitId = existing?.id ?? newId("vis");
  if (existing) {
    stmts.push(
      db
        .prepare("UPDATE visits SET diagnosis = COALESCE(?, diagnosis), advice = COALESCE(?, advice), followup_date = COALESCE(?, followup_date), updated_by = ?, updated_at = ? WHERE id = ?")
        .bind(body.diagnosis || null, body.advice || null, body.followupDate ?? null, me.id, ts, visitId),
    );
  } else {
    stmts.push(
      db
        .prepare(`INSERT INTO visits (id, patient_id, appointment_id, date, complaints, diagnosis, advice, followup_date, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(visitId, a.patient_id, a.id, a.date, a.complaint, body.diagnosis || null, body.advice || null, body.followupDate ?? null, me.id, me.id, ts, ts),
    );
  }
  // Park the visit in "tests"; advance() then moves it on using every open task,
  // including ones ordered in an earlier round (e.g. pharmacy waiting since the first consultation).
  stmts.push(
    db
      .prepare("UPDATE appointments SET stage = 'tests', stage_at = ?, return_to_doctor = ?, doctor_id = ?, updated_at = ? WHERE id = ?")
      .bind(ts, body.returnToDoctor && (tests.length || body.consults.length) ? 1 : 0, a.assigned_doctor_id ?? me.id, ts, a.id),
  );
  stmts.push(auditStmt(db, me.id, "finish_consultation", "appointment", a.id, { orders: body.orders.map((o) => o.department) }));
  await db.batch(stmts);
  await advance(db, a.id);
  const next = (await loadVisit(db, a.id)).stage;
  if (body.followupDate) await scheduleVisitFollowups(db, { id: visitId, patient_id: a.patient_id, followup_date: body.followupDate }, a.patient_phone);
  const whatsapp = await maybeSendPrescriptions(c.env, c.executionCtx, a.id);
  return c.json({ ok: true, next, whatsapp });
});

workflowRoutes.post("/buzz", async (c) => {
  const me = c.get("user");
  if (!can(c, "records.clinical")) throw new ApiError(403, "Only the doctor can call the assistant");
  const body = await readJson(c, z.object({ preset: z.string().optional(), message: z.string().max(200).optional(), target: z.enum(DEPARTMENT_KEYS as [Department, ...Department[]]).default("reception"), appointmentId: z.string().optional() }));
  const preset = BUZZ_PRESETS.find((p) => p.key === body.preset);
  const message = body.message?.trim() || (preset ? `${preset.hi} · ${preset.en}` : "Doctor is calling you in the cabin");
  const db = c.env.DB;
  // Collapse repeated presses into one ringing buzz.
  await db.prepare("UPDATE buzzes SET acked_at = ?, acked_by = ? WHERE from_user = ? AND target = ? AND acked_at IS NULL").bind(nowIso(), me.id, me.id, body.target).run();
  const id = newId("bz");
  await db.prepare("INSERT INTO buzzes (id, from_user, target, message, appointment_id, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, me.id, body.target, message, body.appointmentId ?? null, nowIso()).run();
  return c.json({ id });
});

workflowRoutes.post("/buzz/:id/ack", async (c) => {
  const me = c.get("user");
  const res = await c.env.DB.prepare("UPDATE buzzes SET acked_at = ?, acked_by = ? WHERE id = ? AND acked_at IS NULL").bind(nowIso(), me.id, c.req.param("id")).run();
  return c.json({ ok: true, changed: res.meta.changes });
});

workflowRoutes.get("/buzz/status", async (c) => {
  const me = c.get("user");
  const row = await c.env.DB.prepare(
    "SELECT b.id, b.created_at, b.acked_at, u.name AS acked_name FROM buzzes b LEFT JOIN users u ON u.id = b.acked_by WHERE b.from_user = ? ORDER BY b.created_at DESC LIMIT 1",
  )
    .bind(me.id)
    .first();
  return c.json({ last: row ?? null });
});

// ─── Staff tasks ───────────────────────────────────────────────────────────

workflowRoutes.get("/tasks/mine", async (c) => {
  const db = c.env.DB;
  const me = c.get("user");
  const deps = await myDepartments(c);
  const ph = deps.map(() => "?").join(",") || "''";
  const since = new Date(Date.now() - 18 * 3600_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT t.*, p.name AS patient_name, p.uid AS patient_uid, p.age AS patient_age, p.gender AS patient_gender, a.token_no, s.code AS service_code, a.complaint, a.stage,
              (SELECT id FROM prescriptions r WHERE r.appointment_id = t.appointment_id AND r.status = 'final' ORDER BY r.signed_at LIMIT 1) AS rx_id,
              (SELECT group_concat(id) FROM prescriptions r WHERE r.appointment_id = t.appointment_id AND r.status = 'final') AS rx_ids
       FROM tasks t JOIN patients p ON p.id = t.patient_id JOIN appointments a ON a.id = t.appointment_id JOIN services s ON s.id = a.service_id
       WHERE (t.assigned_to = ? OR (t.assigned_to IS NULL AND t.department IN (${ph})))
         AND (t.status IN ('pending','in_progress') OR (t.status IN ('done','verified') AND t.done_at > ?))
         AND t.kind NOT IN ('note', 'consult')
       ORDER BY CASE t.status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, t.created_at`,
    )
    .bind(me.id, ...deps, since)
    .all<Task & { service_code: string; token_no: number }>();
  return c.json({ departments: deps, tasks: results.map((t) => ({ ...t, token: tokenLabel({ service_code: t.service_code, token_no: t.token_no }) })) });
});

async function loadTaskFor(c: Context<AppEnv>, id: string) {
  const t = await c.env.DB.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<Task>();
  if (!t) throw new ApiError(404, "Task not found");
  const me: AuthUser = c.get("user");
  const deps = await myDepartments(c);
  if (me.role === "staff" && t.assigned_to !== me.id && !(t.assigned_to === null && deps.includes(t.department))) throw new ApiError(403, "This task belongs to another department");
  return t;
}

workflowRoutes.post("/tasks/:id/start", async (c) => {
  const me = c.get("user");
  const t = await loadTaskFor(c, c.req.param("id"));
  if (t.status !== "pending") throw new ApiError(409, `Task is ${t.status}`);
  const ts = nowIso();
  // Taking an unassigned department task assigns it to you, so two people don't do the same test.
  await c.env.DB.prepare("UPDATE tasks SET status = 'in_progress', started_at = ?, started_by = ?, assigned_to = COALESCE(assigned_to, ?), updated_at = ? WHERE id = ? AND status = 'pending'")
    .bind(ts, me.id, me.id, ts, t.id)
    .run();
  return c.json({ ok: true });
});

workflowRoutes.post("/tasks/:id/done", async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ note: z.string().max(1000).optional(), amount: z.number().int().min(0).max(1_000_000).optional(), items: z.array(taskItem).max(30).optional() }));
  const t = await loadTaskFor(c, c.req.param("id"));
  if (!["pending", "in_progress"].includes(t.status)) throw new ApiError(409, `Task is ${t.status}`);
  if (t.kind === "vitals") {
    const since = new Date(new Date(t.created_at).getTime() - 6 * 3600_000).toISOString();
    const v = await db.prepare("SELECT COUNT(*) AS n FROM vitals WHERE patient_id = ? AND recorded_at >= ?").bind(t.patient_id, since).first<{ n: number }>();
    if (!v?.n) throw new ApiError(409, "Record the vitals before marking this done");
  }
  if (t.kind === "pharmacy" && body.amount === undefined) throw new ApiError(422, "Enter the bill amount");
  // Per-test amounts: the task amount is their sum, and each amount is remembered as the next suggestion.
  const items = body.items?.length ? body.items : null;
  if (items && items.some((i) => i.amount == null)) throw new ApiError(422, "Enter the amount for every test (0 if free)");
  const amount = items ? items.reduce((s, i) => s + (i.amount ?? 0), 0) : body.amount ?? null;
  const ts = nowIso();
  await db.batch([
    db
      .prepare("UPDATE tasks SET status = 'done', result_note = ?, amount = ?, items = COALESCE(?, items), done_at = ?, done_by = ?, assigned_to = COALESCE(assigned_to, ?), updated_at = ? WHERE id = ?")
      .bind(body.note ?? null, amount, items ? JSON.stringify(items) : null, ts, me.id, me.id, ts, t.id),
    ...(items ?? []).filter((i) => i.testId && i.amount).map((i) => db.prepare("UPDATE lab_tests SET last_amount = ? WHERE id = ? AND rate IS NULL").bind(i.amount, i.testId)),
    db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(ts, t.appointment_id),
    auditStmt(db, me.id, "task_done", "task", t.id, { kind: t.kind, department: t.department, amount, items: items?.length }),
  ]);
  if (t.kind === "vitals") await setStage(db, t.appointment_id, "vitals_done").run();
  else {
    await advance(db, t.appointment_id);
    await maybeSendPrescriptions(c.env, c.executionCtx, t.appointment_id);
  }
  return c.json({ ok: true });
});

/** Reception ticks off a doctor's note once handled. */
workflowRoutes.post("/tasks/:id/ack", desk, async (c) => {
  const me = c.get("user");
  const ts = nowIso();
  await c.env.DB.prepare("UPDATE tasks SET status = 'done', done_at = ?, done_by = ?, updated_at = ? WHERE id = ? AND kind = 'note'").bind(ts, me.id, ts, c.req.param("id")).run();
  return c.json({ ok: true });
});

workflowRoutes.post("/tasks/:id/cancel", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const t = await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(c.req.param("id")).first<Task>();
  if (!t) throw new ApiError(404, "Task not found");
  await db.batch([
    db.prepare("UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(nowIso(), t.id),
    auditStmt(db, me.id, "task_cancel", "task", t.id),
  ]);
  await advance(db, t.appointment_id);
  return c.json({ ok: true });
});

// ─── Referrals to another doctor ───────────────────────────────────────────

async function loadConsult(c: Context<AppEnv>) {
  const t = await c.env.DB.prepare("SELECT * FROM tasks WHERE id = ? AND kind = 'consult'").bind(c.req.param("id")).first<Task>();
  if (!t) throw new ApiError(404, "Referral not found");
  const me = c.get("user");
  if (t.assigned_to !== me.id && me.role !== "admin") throw new ApiError(403, "This patient was sent to another doctor");
  return t;
}

/** The referred doctor calls the patient in; reception is buzzed to send them. */
workflowRoutes.post("/consults/:id/start", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const t = await loadConsult(c);
  if (t.status !== "pending") throw new ApiError(409, `Referral is ${t.status}`);
  const a = await loadVisit(db, t.appointment_id);
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE tasks SET status = 'in_progress', started_at = ?, started_by = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(ts, me.id, ts, t.id),
    db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(ts, a.id),
    db.prepare("UPDATE buzzes SET acked_at = ?, acked_by = ? WHERE from_user = ? AND target = 'reception' AND acked_at IS NULL").bind(ts, me.id, me.id),
    db
      .prepare("INSERT INTO buzzes (id, from_user, target, message, appointment_id, created_at) VALUES (?, ?, 'reception', ?, ?, ?)")
      .bind(newId("bz"), me.id, `${a.patient_name} (${tokenLabel(a)}) को ${me.name} के केबिन में भेजें · Send ${a.patient_name} to ${me.name}`, a.id, ts),
  ]);
  return c.json({ ok: true });
});

workflowRoutes.post("/consults/:id/finish", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(
    c,
    z.object({
      orders: orderList.default([]),
      noteForReception: z.string().max(1000).optional(),
      returnToReferrer: z.boolean().default(false),
      waiveFee: z.boolean().default(false),
    }),
  );
  const t = await loadConsult(c);
  if (!["pending", "in_progress"].includes(t.status)) throw new ApiError(409, `Referral is ${t.status}`);
  const a = await loadVisit(db, t.appointment_id);
  const profile = await getProfile(db, t.assigned_to ?? me.id);
  const fee = profile?.fee_mode === "extra" && profile.fee && !body.waiveFee ? profile.fee : null;
  const ts = nowIso();
  const tests = body.orders.filter((o) => o.department !== "pharmacy");
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("UPDATE tasks SET status = 'done', amount = ?, result_note = ?, done_at = ?, done_by = ?, updated_at = ? WHERE id = ?")
      .bind(fee, body.waiveFee ? "Fee waived by doctor" : null, ts, me.id, ts, t.id),
    db.prepare("UPDATE appointments SET return_to_doctor = MAX(return_to_doctor, ?), updated_at = ? WHERE id = ?").bind(body.returnToReferrer ? 1 : 0, ts, a.id),
    auditStmt(db, me.id, "finish_referral", "task", t.id, { fee, orders: body.orders.map((o) => o.department) }),
  ];
  for (const o of body.orders) {
    const pharmacy = o.department === "pharmacy";
    if (pharmacy && (await db.prepare("SELECT 1 FROM tasks WHERE appointment_id = ? AND kind = 'pharmacy' AND status IN ('waiting','pending','in_progress')").bind(a.id).first())) continue;
    stmts.push(
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, items, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, pharmacy ? "pharmacy" : "test", o.department, pharmacy ? "Give medicines as prescribed" : DEPARTMENTS[o.department].en, o.instructions ?? (o.items?.length ? o.items.map(itemLabel).join(", ") : null), pharmacy ? null : await withRates(db, o.items), pharmacy && tests.length ? "waiting" : "pending", me.id, ts, ts),
    );
  }
  if (body.noteForReception?.trim()) {
    stmts.push(
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'note', 'reception', ?, ?, 'pending', ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, `Note from ${me.name}`, body.noteForReception.trim(), me.id, ts, ts),
    );
  }
  await db.batch(stmts);
  if (tests.length && a.stage !== "tests") await setStage(db, a.id, "tests").run();
  await advance(db, a.id);
  const whatsapp = await maybeSendPrescriptions(c.env, c.executionCtx, a.id);
  return c.json({ ok: true, next: (await loadVisit(db, a.id)).stage, fee, whatsapp });
});

/** Active doctors, for referrals and assigning services. */
workflowRoutes.get("/doctors", requirePermission("bookings.view"), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.name, p.speciality_en, p.speciality_hi, p.is_primary, p.fee_mode, p.fee FROM users u JOIN doctor_profiles p ON p.user_id = u.id
     WHERE u.active = 1 ORDER BY p.is_primary DESC, u.name`,
  ).all<{ id: string; name: string; speciality_en: string; speciality_hi: string; is_primary: number; fee_mode: string; fee: number | null }>();
  return c.json({ doctors: results.map((d) => ({ id: d.id, name: d.name, speciality: d.speciality_en, specialityHi: d.speciality_hi, isPrimary: d.is_primary === 1, feeMode: d.fee_mode, fee: d.fee })) });
});

// ─── Prescription on WhatsApp: status, send now, share by hand ─────────────

workflowRoutes.get("/visits/:id/prescriptions/status", requirePermission("bookings.view"), async (c) => c.json(await rxSendState(c.env.DB, c.req.param("id"))));

workflowRoutes.post("/visits/:id/prescriptions/send", async (c) => {
  if (!can(c, "frontdesk.manage") && !can(c, "records.clinical")) throw new ApiError(403, "Not allowed");
  const result = await sendVisitPrescriptions(c.env, c.executionCtx, c.req.param("id"));
  await auditStmt(c.env.DB, c.get("user").id, "send_prescription", "appointment", c.req.param("id"), { result }).run();
  return c.json({ result });
});

/** Text and link for sending by hand from the reception phone (wa.me) when the automatic message can't go. */
workflowRoutes.get("/visits/:id/prescriptions/share", requirePermission("bookings.view"), async (c) => {
  const db = c.env.DB;
  const a = await loadVisit(db, c.req.param("id"));
  const rx = await db.prepare("SELECT id, share_token FROM prescriptions WHERE appointment_id = ? AND status = 'final' ORDER BY signed_at DESC LIMIT 1").bind(a.id).first<{ id: string; share_token: string }>();
  if (!rx) throw new ApiError(409, "No signed prescription yet");
  const url = `${c.env.PUBLIC_SITE_URL}/rx?id=${rx.id}&t=${rx.share_token}`;
  const text = `नमस्ते ${a.patient_name.split(" ")[0]}, DSP Neuro Center से आपका पर्चा: ${url}\nYour prescription from DSP Neuro Center.`;
  return c.json({ phone: a.patient_phone, url, text, waUrl: `https://wa.me/${a.patient_phone}?text=${encodeURIComponent(text)}` });
});
