/**
 * In-clinic workflow: front desk board, staff tasks, doctor's attending screen
 * and the "call assistant" buzzer. See packages/shared/src/workflow.ts for the
 * stage diagram.
 */
import {
  BUZZ_PRESETS,
  DEPARTMENT_KEYS,
  DEPARTMENTS,
  FINISHED_TASK,
  addDays,
  ORDERABLE,
  STAFF_TYPE_DEPARTMENTS,
  isDate,
  istNow,
  istToUtc,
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
import { VISIT_DOCTOR_SQL, accessFor, assertPatientAccess, assertVisitAccess, getProfile, patientScope, redactRows } from "../services/doctors";
import { notifyTurnSoon, scheduleValidityReminder, scheduleVisitFollowups } from "../services/notifications";
import { maybeSendPrescriptions, rxSendState, sendVisitPrescriptions } from "../services/rxsend";

export const workflowRoutes = new Hono<AppEnv>();

/** One test on a department task. Amount is filled in by the department. */
export const taskItem = z.object({
  testId: z.string().max(60).optional(),
  name: z.string().trim().min(1).max(160),
  side: z.enum(["Rt", "Lt", "Both"]).optional(),
  amount: z.number().int().min(0).max(1_000_000).nullable().optional(),
  /** Why the technician charged something other than the fixed rate. */
  overrideReason: z.string().trim().max(200).optional(),
});
export type TaskItem = z.infer<typeof taskItem>;
const orderList = z
  .array(z.object({ department: z.enum(ORDERABLE as [Department, ...Department[]]), instructions: z.string().max(500).optional(), items: z.array(taskItem).max(30).optional() }))
  .max(12);
/** "X-ray Knee AP/Lat (Rt)" */
export const itemLabel = (i: { name: string; side?: string | null }) => (i.side ? `${i.name} (${i.side})` : i.name);
/** Items with the rate (or last amount used) filled in as a suggestion. */
export async function withRates(db: D1Database, items?: TaskItem[]) {
  if (!items?.length) return null;
  const ids = items.map((i) => i.testId).filter((x): x is string => Boolean(x));
  const rates = new Map<string, number | null>();
  if (ids.length) {
    const { results } = await db.prepare(`SELECT id, COALESCE(rate, last_amount) AS r FROM lab_tests WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ id: string; r: number | null }>();
    for (const r of results) rates.set(r.id, r.r);
  }
  return JSON.stringify(items.map((i) => ({ ...i, amount: i.amount ?? (i.testId ? rates.get(i.testId) ?? null : null) })));
}

type Order = z.infer<typeof orderList>[number];
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
/** Name + side key, for tests typed without a test id. */
const itemKey = (i: { name: string; side?: string | null }) => `${norm(i.name)}|${i.side ?? ""}`;

/**
 * Drop what this visit already has, so a second Finish (after the doctor saw the
 * reports) doesn't order every test and the pharmacy again. A test is "already
 * ordered" when a non-cancelled task of the same department has it (same test id,
 * else same name and side). Orders with nothing new are left out.
 */
async function newOrdersOnly(db: D1Database, apptId: string, orders: Order[]) {
  const { results } = await db
    .prepare("SELECT kind, department, instructions, items FROM tasks WHERE appointment_id = ? AND kind IN ('test','pharmacy') AND status != 'cancelled'")
    .bind(apptId)
    .all<{ kind: string; department: Department; instructions: string | null; items: string | null }>();
  const hasPharmacy = results.some((t) => t.kind === "pharmacy");
  const out: Order[] = [];
  for (const o of orders) {
    if (o.department === "pharmacy") {
      if (!hasPharmacy && !out.some((x) => x.department === "pharmacy")) out.push(o);
      continue;
    }
    const same = results.filter((t) => t.department === o.department);
    if (!same.length) {
      out.push(o);
      continue;
    }
    const ids = new Set<string>();
    const keys = new Set<string>();
    const names = new Set<string>();
    for (const t of same) {
      for (const i of parseItems(t.items)) {
        if (i.testId) ids.add(i.testId);
        keys.add(itemKey(i));
        names.add(norm(itemLabel(i)));
      }
      for (const part of (t.instructions ?? "").split(",")) if (norm(part)) names.add(norm(part));
      if (norm(t.instructions)) names.add(norm(t.instructions));
    }
    if (o.items?.length) {
      const fresh = o.items.filter((i) => !(i.testId ? ids.has(i.testId) : keys.has(itemKey(i)) || names.has(norm(itemLabel(i)))));
      if (fresh.length) out.push({ ...o, items: fresh, instructions: fresh.length === o.items.length ? o.instructions : undefined });
      continue;
    }
    // Typed text only: new if any part of it isn't on this department's tasks yet.
    const parts = (o.instructions ?? "").split(",").map(norm).filter(Boolean);
    if (parts.length && parts.some((p) => !names.has(p)) && !names.has(norm(o.instructions))) out.push(o);
  }
  return out;
}

function parseItems(raw: string | null | undefined): TaskItem[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

type Row = AppointmentView & { stage: Stage | null; stage_at: string | null; return_to_doctor: number; sent_to_doctor_at: string | null; priority: number; arrived_at: string | null };
const BOARD_SELECT = APPOINTMENT_SELECT.replace(
  "a.verified_at, a.created_at, a.updated_at",
  `a.verified_at, a.created_at, a.updated_at, a.stage, a.stage_at, a.return_to_doctor, a.sent_to_doctor_at, a.priority, a.arrived_at,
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
  items: string | null;
  cancel_reason: string | null;
  report_due: string | null;
  result_seen_at: string | null;
};

const OPEN_SQL = "('waiting','pending','in_progress')";
const FINISHED_SQL = `(${FINISHED_TASK.map((s) => `'${s}'`).join(",")})`;

/**
 * Vitals taken on this visit: at or after the patient arrived (or, when the
 * arrival time is unknown, on the visit's day). Old vitals from a visit
 * earlier the same day don't count.
 */
async function hasVisitVitals(db: D1Database, a: { patient_id: string; arrived_at?: string | null; date: string }) {
  const since = a.arrived_at ?? istToUtc(a.date, "00:00").toISOString();
  const v = await db.prepare("SELECT COUNT(*) AS n FROM vitals WHERE patient_id = ? AND recorded_at >= ?").bind(a.patient_id, since).first<{ n: number }>();
  return (v?.n ?? 0) > 0;
}

/** A live (not cancelled) bill already made for the visit. */
async function hasLiveBill(db: D1Database, apptId: string) {
  return Boolean(await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(apptId).first());
}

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
  // awaiting_report counts as finished: the sample is taken and the patient can move on.
  const open = (t: Task) => ["waiting", "pending", "in_progress"].includes(t.status);
  const tests = tasks.filter((t) => t.kind === "test" || t.kind === "consult");
  const pharmacy = tasks.filter((t) => t.kind === "pharmacy");
  if (tests.some(open)) return a.stage === "tests" ? undefined : setStage(db, apptId, "tests").run();
  // return_to_doctor: the doctor asked to see the reports, or an OPD patient was sent for tests before
  // seeing the doctor. A tests-only visit has it at 0 and goes on to pharmacy/checkout.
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
  // Doctors: results of their patients they haven't looked at yet (also changes the rev, so screens refresh).
  const results = isDoctor ? await countNewResults(db, user.id) : 0;
  return c.json({
    prints: prints.results,
    rev: `${appt?.m ?? ""}|${task?.m ?? ""}|${buzz.results.length}|${prints.results.length}|${results}`,
    buzzes: buzz.results,
    myOpenTasks: open?.n ?? 0,
    newResults: results,
    departments: deps,
  });
});

// ─── Board ─────────────────────────────────────────────────────────────────

workflowRoutes.get("/board", requirePermission("bookings.view"), async (c) => {
  const db = c.env.DB;
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const me = c.get("user");
  const access = await accessFor(c);
  // Doctors who don't run the desk only ever get their own patients.
  // The clinic's own doctors (doctor profile + full rights) share general OPD. The IT admin is not a doctor.
  // A doctor limited to assigned patients never gets the shared pool, even with desk rights.
  const pool = me.isDoctor && can(c, "frontdesk.manage") && access.scope !== "assigned";
  const mine = c.req.query("mine") === "1" || (me.role === "doctor" && !pool);
  // Mine = assigned to me, referred to me, or (for the clinic's own doctors) general OPD not tied to anyone.
  const filter = mine
    ? ` AND (COALESCE(a.doctor_id, s.doctor_id) = ? OR EXISTS (SELECT 1 FROM tasks k WHERE k.appointment_id = a.id AND k.kind = 'consult' AND k.assigned_to = ?)${pool ? " OR COALESCE(a.doctor_id, s.doctor_id) IS NULL" : ""})`
    : "";
  const [{ results: rows }, { results: tasks }] = await Promise.all([
    // Priority (emergency) visits first in every lane and in the doctor's queue.
    db.prepare(`${BOARD_SELECT} WHERE a.date = ? AND a.status != 'cancelled'${filter} ORDER BY a.priority DESC, a.slot_start, a.token_no`).bind(date, ...(mine ? [me.id, me.id] : [])).all<Row>(),
    db.prepare("SELECT t.* FROM tasks t JOIN appointments a ON a.id = t.appointment_id WHERE a.date = ? ORDER BY t.created_at").bind(date).all<Task>(),
  ]);
  const { results: names } = await db.prepare("SELECT id, name FROM users").all<{ id: string; name: string }>();
  const nameOf = Object.fromEntries(names.map((u) => [u.id, u.name]));
  const hideBilling = access.hide.includes("billing");
  const withNames = tasks.map((t) => ({ ...t, amount: hideBilling ? null : t.amount, assigned_name: t.assigned_to ? nameOf[t.assigned_to] ?? null : null, done_name: t.done_by ? nameOf[t.done_by] ?? null : null }));
  return c.json({ date, visits: redactRows(access, rows).map((r) => view(r, withNames as Task[])) });
});

/**
 * Visits from earlier days that were started (arrived or further) but never
 * billed or closed, so the desk can finish them instead of losing the charges.
 */
workflowRoutes.get("/board/stale", requirePermission("bookings.view"), async (c) => {
  const db = c.env.DB;
  const today = istNow().date;
  const access = await accessFor(c);
  const scope = patientScope(c, access);
  const { results: rows } = await db
    .prepare(
      `${BOARD_SELECT} WHERE a.date < ? AND a.date >= ? AND a.status NOT IN ('completed','cancelled','no_show')
       AND (a.stage IS NOT NULL OR a.status IN ('arrived','in_consultation')) AND COALESCE(a.stage, '') != 'done'${scope.sql}
       ORDER BY a.date DESC, a.slot_start, a.token_no LIMIT 50`,
    )
    .bind(today, addDays(today, -60), ...scope.binds)
    .all<Row>();
  if (!rows.length) return c.json({ visits: [] });
  const { results: tasks } = await db
    .prepare(`SELECT * FROM tasks WHERE appointment_id IN (${rows.map(() => "?").join(",")}) ORDER BY created_at`)
    .bind(...rows.map((r) => r.id))
    .all<Task>();
  const hideBilling = access.hide.includes("billing");
  return c.json({ visits: redactRows(access, rows).map((r) => view(r, hideBilling ? tasks.map((t) => ({ ...t, amount: null })) : tasks)) });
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
    db
      .prepare("UPDATE appointments SET status = 'arrived', verified_at = COALESCE(verified_at, ?), arrived_at = COALESCE(arrived_at, ?), stage = 'arrived', stage_at = ?, status_changed_at = ?, updated_at = ? WHERE id = ?")
      .bind(ts, ts, ts, ts, ts, a.id),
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
  // Vitals taken on this visit. An emergency (priority) patient may go in without them.
  if (!a.priority && !(await hasVisitVitals(db, a))) throw new ApiError(409, "No vitals recorded for this visit yet. Allocate a staff member or enter vitals first.");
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
  // Priority (emergency) patients can go straight in from arrival, without vitals.
  const allowed = a.priority ? ["arrived", "vitals", "vitals_done", "ready", "review"] : ["ready", "review"];
  if (!allowed.includes(a.stage ?? "")) throw new ApiError(409, "Verify the vitals before sending the patient to the doctor");
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE appointments SET status = 'in_consultation', sent_to_doctor_at = ?, status_changed_at = ? WHERE id = ?").bind(ts, ts, a.id),
    // Vitals work still open for a priority patient is no longer needed.
    db.prepare("UPDATE tasks SET status = 'cancelled', cancel_reason = 'sent in as priority', updated_at = ? WHERE appointment_id = ? AND kind = 'vitals' AND status IN ('pending','in_progress')").bind(ts, a.id),
    setStage(db, a.id, "with_doctor"),
    auditStmt(db, me.id, "send_to_doctor", "appointment", a.id, a.priority ? { priority: true } : undefined),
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
    const open = await db.prepare(`SELECT 1 FROM tasks WHERE appointment_id = ? AND kind = 'consult' AND assigned_to = ? AND status IN ${OPEN_SQL}`).bind(a.id, body.doctorId).first();
    if (open) throw new ApiError(409, `Already sent to ${d.name}`);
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
  const body = await readJson(c, z.object({ force: z.boolean().default(false), reason: z.string().trim().max(300).optional() }));
  const a = await loadVisit(db, c.req.param("id"));
  if (a.status === "completed" || a.stage === "done") throw new ApiError(409, "This visit is already completed");
  if (a.status === "cancelled") throw new ApiError(409, "This visit was cancelled");
  const open = await db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE appointment_id = ? AND status IN ('waiting','pending','in_progress') AND kind != 'note'").bind(a.id).first<{ n: number }>();
  if ((open?.n ?? 0) > 0 && !body.force) throw new ApiError(409, `${open!.n} department task(s) are still open`, "open_tasks");
  // Work that was charged but would never be billed: only the admin may close it, and must say why.
  const charged = await db
    .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM tasks WHERE appointment_id = ? AND status IN ${FINISHED_SQL} AND amount > 0`)
    .bind(a.id)
    .first<{ n: number; total: number }>();
  const unbilled = (charged?.n ?? 0) > 0 && !(await hasLiveBill(db, a.id));
  if (unbilled) {
    if (me.role !== "admin") throw new ApiError(403, `₹${charged!.total} of tests/medicines is not billed. Make the bill, or ask the admin to close the visit without a bill.`, "unbilled");
    if (!body.reason || body.reason.length < 3) throw new ApiError(422, "Give the reason for closing without a bill", "reason_required");
  }
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE tasks SET status = 'cancelled', cancel_reason = COALESCE(cancel_reason, 'visit completed'), updated_at = ? WHERE appointment_id = ? AND status IN ('waiting','pending','in_progress')").bind(ts, a.id),
    db.prepare("UPDATE appointments SET status = 'completed', status_changed_at = ? WHERE id = ?").bind(ts, a.id),
    setStage(db, a.id, "done"),
    auditStmt(db, me.id, "complete_visit", "appointment", a.id, { forced: body.force, reason: body.reason ?? null, unbilled: unbilled ? charged!.total : 0 }),
  ]);
  await scheduleValidityReminder(db, await loadVisit(db, a.id));
  await maybeSendPrescriptions(c.env, c.executionCtx, a.id);
  return c.json({ ok: true });
});

/** Emergency / priority patient: goes first in every queue and may skip vitals. */
workflowRoutes.post("/visits/:id/priority", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ on: z.boolean() }));
  const a = await loadVisit(db, c.req.param("id"));
  if (a.stage === "done" || ["completed", "cancelled", "no_show"].includes(a.status)) throw new ApiError(409, "This visit is closed");
  await db.batch([
    db.prepare("UPDATE appointments SET priority = ?, updated_at = ? WHERE id = ?").bind(body.on ? 1 : 0, nowIso(), a.id),
    auditStmt(db, me.id, body.on ? "priority_on" : "priority_off", "appointment", a.id),
  ]);
  return c.json({ ok: true, priority: body.on });
});

/**
 * The doctor saw the patient but forgot to press Finish. Reception moves the
 * visit on as if Finish was pressed with no new orders. Not while the
 * doctor's prescription is still a draft (they may still be writing it).
 */
workflowRoutes.post("/visits/:id/doctor-done", desk, async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const a = await loadVisit(db, c.req.param("id"));
  if (a.stage !== "with_doctor") throw new ApiError(409, "This patient is not with the doctor");
  const { results: rxs } = await db.prepare("SELECT id, status, data FROM prescriptions WHERE appointment_id = ?").bind(a.id).all<{ id: string; status: string; data: string }>();
  if (rxs.some((r) => r.status === "draft")) throw new ApiError(409, "The doctor's prescription is not signed yet. Ask the doctor to sign or finish.", "rx_unsigned");
  const meds = rxs.some((r) => {
    try {
      const d = JSON.parse(r.data) as { medicines?: unknown[]; pharmacy?: boolean };
      return (d.medicines?.length ?? 0) > 0 && d.pharmacy !== false;
    } catch {
      return false;
    }
  });
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [];
  const hasPharmacy = await db.prepare("SELECT 1 FROM tasks WHERE appointment_id = ? AND kind = 'pharmacy' AND status != 'cancelled'").bind(a.id).first();
  if (meds && !hasPharmacy) {
    stmts.push(
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'pharmacy', 'pharmacy', 'Give medicines as prescribed', NULL, 'pending', ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, me.id, ts, ts),
    );
  }
  stmts.push(
    db.prepare("UPDATE appointments SET stage = 'tests', stage_at = ?, return_to_doctor = 0, doctor_id = COALESCE(doctor_id, ?), updated_at = ? WHERE id = ? AND stage = 'with_doctor'").bind(ts, a.assigned_doctor_id ?? a.doctor_id, ts, a.id),
    auditStmt(db, me.id, "doctor_done_by_desk", "appointment", a.id, { pharmacy: meds && !hasPharmacy }),
  );
  await db.batch(stmts);
  await advance(db, a.id);
  const whatsapp = await maybeSendPrescriptions(c.env, c.executionCtx, a.id);
  return c.json({ ok: true, next: (await loadVisit(db, a.id)).stage, whatsapp });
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
      /** Give the medicines straight away instead of after the tests. */
      pharmacyNow: z.boolean().default(false),
    }),
  );
  const a = await loadVisit(db, c.req.param("id"));
  if (!["with_doctor", "review"].includes(a.stage ?? "")) throw new ApiError(409, "This patient is not with the doctor");
  // A doctor limited to assigned patients only finishes visits that are theirs (a referral is finished under /consults).
  if ((await accessFor(c)).scope === "assigned" && a.doctor_id !== me.id) throw new ApiError(403, "This patient has not been sent to you");
  if (me.role === "doctor" && (a.assigned_doctor_id ? a.assigned_doctor_id !== me.id : false) && !can(c, "frontdesk.manage")) throw new ApiError(403, "This patient is with another doctor");
  // A general-OPD patient another doctor has taken can't be finished by a second doctor.
  if (me.isDoctor && a.assigned_doctor_id && a.assigned_doctor_id !== me.id && me.role !== "admin") {
    const owner = await claimedBy(db, a);
    if (owner) throw new ApiError(409, `${owner} has taken this patient`, "claimed");
  }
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
  const orders = await newOrdersOnly(db, a.id, body.orders);
  const tests = orders.filter((o) => o.department !== "pharmacy");
  const pharmacy = orders.filter((o) => o.department === "pharmacy");
  const testsOpen = tests.length > 0 || body.consults.length > 0 || Boolean(await db.prepare(`SELECT 1 FROM tasks WHERE appointment_id = ? AND kind IN ('test','consult') AND status IN ${OPEN_SQL}`).bind(a.id).first());
  if (body.pharmacyNow) {
    // Medicines now: a pharmacy task left waiting from an earlier round opens too.
    stmts.push(db.prepare("UPDATE tasks SET status = 'pending', updated_at = ? WHERE appointment_id = ? AND kind = 'pharmacy' AND status = 'waiting'").bind(ts, a.id));
  }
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
        .bind(newId("tsk"), a.id, a.patient_id, o.instructions ?? null, testsOpen && !body.pharmacyNow ? "waiting" : "pending", me.id, ts, ts),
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
        // followupDate: a date sets it, null clears it, left out keeps it.
        .prepare("UPDATE visits SET diagnosis = COALESCE(?, diagnosis), advice = COALESCE(?, advice), followup_date = CASE WHEN ? THEN ? ELSE followup_date END, updated_by = ?, updated_at = ? WHERE id = ?")
        .bind(body.diagnosis || null, body.advice || null, body.followupDate !== undefined ? 1 : 0, body.followupDate ?? null, me.id, ts, visitId),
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
      .bind(ts, body.returnToDoctor && testsOpen ? 1 : 0, a.assigned_doctor_id ?? me.id, ts, a.id),
  );
  stmts.push(auditStmt(db, me.id, "finish_consultation", "appointment", a.id, { orders: orders.map((o) => o.department), skipped: body.orders.length - orders.length, pharmacyNow: body.pharmacyNow || undefined }));
  await db.batch(stmts);
  await advance(db, a.id);
  const next = (await loadVisit(db, a.id)).stage;
  if (body.followupDate !== undefined) {
    const v = await db.prepare("SELECT followup_date FROM visits WHERE id = ?").bind(visitId).first<{ followup_date: string | null }>();
    await scheduleVisitFollowups(db, { id: visitId, patient_id: a.patient_id, followup_date: v?.followup_date ?? null }, a.patient_phone);
  }
  const whatsapp = await maybeSendPrescriptions(c.env, c.executionCtx, a.id);
  return c.json({ ok: true, next, whatsapp });
});

async function claimedBy(db: D1Database, a: Row) {
  if (!a.assigned_doctor_id) return null;
  const u = await db.prepare("SELECT name FROM users WHERE id = ?").bind(a.assigned_doctor_id).first<{ name: string }>();
  return u?.name ?? "Another doctor";
}

/**
 * A general-OPD patient (no doctor yet) is taken by the doctor who calls them
 * in, so two doctors sharing the OPD don't both see them as "Now attending".
 */
workflowRoutes.post("/visits/:id/claim", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  if (!me.isDoctor) throw new ApiError(403, "Only a doctor can take a patient");
  const a = await loadVisit(db, c.req.param("id"));
  if (a.stage === "done" || ["completed", "cancelled", "no_show"].includes(a.status)) throw new ApiError(409, "This visit is closed");
  if (a.assigned_doctor_id === me.id) return c.json({ ok: true, doctorId: me.id });
  // General OPD belongs to the primary doctor until claimed; a doctor limited to assigned patients can't take it.
  if ((await accessFor(c)).scope === "assigned" && a.doctor_id !== me.id) throw new ApiError(403, "This patient has not been sent to you");
  if (a.assigned_doctor_id) throw new ApiError(409, `${await claimedBy(db, a)} has already taken this patient`, "claimed");
  const ts = nowIso();
  // Conditional: if two doctors tap at the same moment, only one wins.
  const res = await db.prepare("UPDATE appointments SET doctor_id = ?, updated_at = ? WHERE id = ? AND doctor_id IS NULL").bind(me.id, ts, a.id).run();
  if (!res.meta.changes) {
    const again = await loadVisit(db, a.id);
    if (again.assigned_doctor_id !== me.id) throw new ApiError(409, `${await claimedBy(db, again)} has already taken this patient`, "claimed");
  }
  await auditStmt(db, me.id, "claim_patient", "appointment", a.id).run();
  return c.json({ ok: true, doctorId: me.id });
});

// ─── Results for the doctor ────────────────────────────────────────────────

/** Tests on my patients' visits that finished (or had the sample taken) in the last week and I haven't opened. */
const RESULTS_SQL = `FROM tasks t JOIN appointments a ON a.id = t.appointment_id JOIN services s ON s.id = a.service_id JOIN patients p ON p.id = t.patient_id
  WHERE t.kind = 'test' AND t.status IN ${FINISHED_SQL} AND t.result_seen_at IS NULL AND t.updated_at >= ?
    AND (${VISIT_DOCTOR_SQL} = ? OR EXISTS (SELECT 1 FROM tasks k WHERE k.appointment_id = a.id AND k.kind = 'consult' AND k.assigned_to = ?))`;

async function countNewResults(db: D1Database, userId: string) {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const r = await db.prepare(`SELECT COUNT(*) AS n ${RESULTS_SQL}`).bind(since, userId, userId).first<{ n: number }>();
  return r?.n ?? 0;
}

workflowRoutes.get("/doctor/results", requirePermission("records.clinical"), async (c) => {
  const me = c.get("user");
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.appointment_id, t.patient_id, t.department, t.title, t.instructions, t.items, t.status, t.done_at, t.updated_at, t.result_note,
            p.name AS patient_name, p.uid AS patient_uid, a.date, a.token_no, s.code AS service_code
     ${RESULTS_SQL} ORDER BY t.updated_at DESC LIMIT 50`,
  )
    .bind(since, me.id, me.id)
    .all<{ items: string | null; instructions: string | null; department: Department; service_code: string; token_no: number }>();
  return c.json({
    results: results.map((r) => ({
      ...r,
      token: tokenLabel(r),
      tests: parseItems(r.items).map(itemLabel).join(", ") || r.instructions || DEPARTMENTS[r.department]?.en,
    })),
  });
});

workflowRoutes.post("/tasks/:id/seen", requirePermission("records.clinical"), async (c) => {
  const db = c.env.DB;
  const ts = nowIso();
  // Don't bump updated_at: seeing a result is not a change the desk needs to reload for.
  // Only the visit's doctor (or a doctor it was referred to) marks it seen, so another doctor browsing doesn't clear it.
  const me = c.get("user");
  const res = await db
    .prepare(
      `UPDATE tasks SET result_seen_at = ? WHERE id = ? AND result_seen_at IS NULL AND EXISTS (
         SELECT 1 FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.id = tasks.appointment_id
           AND (${VISIT_DOCTOR_SQL} = ? OR EXISTS (SELECT 1 FROM tasks k WHERE k.appointment_id = a.id AND k.kind = 'consult' AND k.assigned_to = ?)))`,
    )
    .bind(ts, c.req.param("id"), me.id, me.id)
    .run();
  return c.json({ ok: true, changed: res.meta.changes });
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
      `SELECT t.*, p.name AS patient_name, p.uid AS patient_uid, p.age AS patient_age, p.gender AS patient_gender, a.token_no, s.code AS service_code, a.complaint, a.stage, a.date AS visit_date, a.priority,
              (SELECT id FROM prescriptions r WHERE r.appointment_id = t.appointment_id AND r.status = 'final' ORDER BY r.signed_at LIMIT 1) AS rx_id,
              (SELECT group_concat(id) FROM prescriptions r WHERE r.appointment_id = t.appointment_id AND r.status = 'final') AS rx_ids
       FROM tasks t JOIN patients p ON p.id = t.patient_id JOIN appointments a ON a.id = t.appointment_id JOIN services s ON s.id = a.service_id
       WHERE (t.assigned_to = ? OR (t.assigned_to IS NULL AND t.department IN (${ph})))
         AND (t.status IN ('pending','in_progress') OR (t.status IN ('done','verified') AND t.done_at > ?))
         AND t.kind NOT IN ('note', 'consult')
       ORDER BY CASE t.status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, a.priority DESC, t.created_at`,
    )
    .bind(me.id, ...deps, since)
    .all<Task & { service_code: string; token_no: number }>();
  // Reports still to come for my departments, any day, oldest first.
  const { results: reports } = await db
    .prepare(
      `SELECT t.*, p.name AS patient_name, p.uid AS patient_uid, p.age AS patient_age, p.gender AS patient_gender, a.token_no, s.code AS service_code, a.date AS visit_date
       FROM tasks t JOIN patients p ON p.id = t.patient_id JOIN appointments a ON a.id = t.appointment_id JOIN services s ON s.id = a.service_id
       WHERE t.status = 'awaiting_report' AND (t.assigned_to = ? OR t.department IN (${ph}))
       ORDER BY t.done_at, t.created_at LIMIT 100`,
    )
    .bind(me.id, ...deps)
    .all<Task & { service_code: string; token_no: number }>();
  const withToken = <T extends { service_code: string; token_no: number }>(t: T) => ({ ...t, token: tokenLabel({ service_code: t.service_code, token_no: t.token_no }) });
  return c.json({ departments: deps, tasks: results.map(withToken), reports: reports.map(withToken) });
});

async function loadTaskFor(c: Context<AppEnv>, id: string) {
  const t = await c.env.DB.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<Task>();
  if (!t) throw new ApiError(404, "Task not found");
  const me: AuthUser = c.get("user");
  const deps = await myDepartments(c);
  if (me.role === "staff" && t.assigned_to !== me.id && !(t.assigned_to === null && deps.includes(t.department))) throw new ApiError(403, "This task belongs to another department");
  // Doctors may act on any task, except a doctor limited to assigned patients (their own tasks always pass).
  if (me.role === "doctor" && t.assigned_to !== me.id) await assertPatientAccess(c, t.patient_id);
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
  const body = await readJson(
    c,
    z.object({
      note: z.string().max(1000).optional(),
      amount: z.number().int().min(0).max(1_000_000).optional(),
      items: z.array(taskItem).max(30).optional(),
      /** Sample taken / scan done, report comes later: the patient moves on, the task waits for the report. */
      awaitingReport: z.boolean().default(false),
      reportDue: z.string().refine(isDate).optional(),
      /** Reason for charging something other than a test's fixed rate (applies to every item without its own reason). */
      overrideReason: z.string().trim().max(200).optional(),
    }),
  );
  const t = await loadTaskFor(c, c.req.param("id"));
  if (!["pending", "in_progress"].includes(t.status)) throw new ApiError(409, `Task is ${t.status}`);
  if (body.awaitingReport && t.kind !== "test") throw new ApiError(422, "Only tests can wait for a report");
  if (t.kind === "vitals") {
    const a = await db.prepare("SELECT patient_id, arrived_at, date FROM appointments WHERE id = ?").bind(t.appointment_id).first<{ patient_id: string; arrived_at: string | null; date: string }>();
    if (!a || !(await hasVisitVitals(db, a))) throw new ApiError(409, "Record the vitals before marking this done");
  }
  if (t.kind === "pharmacy" && body.amount === undefined) throw new ApiError(422, "Enter the bill amount");
  // Per-test amounts: the task amount is their sum, and each amount is remembered as the next suggestion.
  const items = body.items?.length ? body.items.map((i) => ({ ...i, overrideReason: i.overrideReason || body.overrideReason || undefined })) : null;
  if (items && items.some((i) => i.amount == null)) throw new ApiError(422, "Enter the amount for every test (0 if free)");
  // Every test is charged something (0 if free), or it would never reach the bill.
  if (t.kind === "test" && !items && body.amount === undefined) throw new ApiError(422, "Enter the amount for this test (0 if free)", "amount_required");
  // Fixed-rate tests: a different amount needs a reason (kept in the audit log).
  const rates = new Map<string, number>();
  const ids = (items ?? []).map((i) => i.testId).filter((x): x is string => Boolean(x));
  if (ids.length) {
    const { results } = await db.prepare(`SELECT id, rate FROM lab_tests WHERE rate IS NOT NULL AND id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ id: string; rate: number }>();
    for (const r of results) rates.set(r.id, r.rate);
  }
  const off = (items ?? []).find((i) => i.testId && rates.has(i.testId) && i.amount !== rates.get(i.testId) && !i.overrideReason);
  if (off) throw new ApiError(422, `${itemLabel(off)} has a fixed rate of ₹${rates.get(off.testId!)}. Give a reason to charge ₹${off.amount}.`, "rate_override");
  const amount = items ? items.reduce((s, i) => s + (i.amount ?? 0), 0) : body.amount ?? null;
  const ts = nowIso();
  const status = body.awaitingReport ? "awaiting_report" : "done";
  // Pharmacy marked done by hand (no GST bill made in the pharmacy screen): keep a trail of who entered what.
  const manualPharmacy = t.kind === "pharmacy" && !(await db.prepare("SELECT 1 FROM pharmacy_sales WHERE appointment_id = ? AND cancelled_at IS NULL").bind(t.appointment_id).first().catch(() => null));
  const res = await db.batch([
    db
      .prepare(
        `UPDATE tasks SET status = ?, result_note = ?, amount = ?, items = COALESCE(?, items), report_due = ?, result_seen_at = NULL, done_at = ?, done_by = ?, assigned_to = COALESCE(assigned_to, ?), updated_at = ?
         WHERE id = ? AND status IN ('pending','in_progress')`,
      )
      .bind(status, body.note ?? null, amount, items ? JSON.stringify(items) : null, body.awaitingReport ? body.reportDue ?? null : null, ts, me.id, me.id, ts, t.id),
    ...(items ?? []).filter((i) => i.testId && i.amount).map((i) => db.prepare("UPDATE lab_tests SET last_amount = ? WHERE id = ? AND rate IS NULL").bind(i.amount, i.testId)),
    db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(ts, t.appointment_id),
    auditStmt(db, me.id, manualPharmacy ? "pharmacy_done_manual" : "task_done", "task", t.id, {
      kind: t.kind,
      department: t.department,
      status,
      amount,
      items: items?.map((i) => ({ testId: i.testId ?? null, name: itemLabel(i), amount: i.amount, rate: i.testId ? rates.get(i.testId) ?? null : null, ...(i.overrideReason ? { overrideReason: i.overrideReason } : {}) })),
    }),
  ]);
  if (!res[0]?.meta.changes) throw new ApiError(409, "This task was just finished by someone else");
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

/** Reception, or the department the task belongs to, may remove or move it. */
async function loadTaskForChange(c: Context<AppEnv>, id: string) {
  if (can(c, "frontdesk.manage")) {
    const t = await c.env.DB.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<Task>();
    if (!t) throw new ApiError(404, "Task not found");
    if (c.get("user").role === "doctor" && t.assigned_to !== c.get("user").id) await assertPatientAccess(c, t.patient_id);
    return t;
  }
  return loadTaskFor(c, id);
}

async function assertVisitOpen(db: D1Database, apptId: string) {
  const a = await db.prepare("SELECT status, stage FROM appointments WHERE id = ?").bind(apptId).first<{ status: string; stage: string | null }>();
  if (!a || a.status === "completed" || a.status === "cancelled" || a.stage === "done") throw new ApiError(409, "This visit is already closed");
  if (await hasLiveBill(db, apptId)) throw new ApiError(409, "This visit is already billed. Cancel the bill first.");
}

/** Remove a wrong or refused test (or other open work). The reason is kept on the task. */
workflowRoutes.post("/tasks/:id/cancel", async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3, "Give the reason for removing it").max(300) }));
  const t = await loadTaskForChange(c, c.req.param("id"));
  if (t.kind === "note") throw new ApiError(422, "Use Done for notes");
  const res = await db
    .prepare(`UPDATE tasks SET status = 'cancelled', cancel_reason = ?, updated_at = ? WHERE id = ? AND status IN ${OPEN_SQL}`)
    .bind(body.reason, nowIso(), t.id)
    .run();
  if (!res.meta.changes) throw new ApiError(409, `This is already ${t.status.replace("_", " ")}; only open work can be removed`);
  await db.batch([
    auditStmt(db, me.id, "task_cancel", "task", t.id, { reason: body.reason, kind: t.kind, department: t.department, items: t.items }),
    db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(nowIso(), t.appointment_id),
  ]);
  // Removing the last open test lets the patient move on.
  await advance(db, t.appointment_id);
  return c.json({ ok: true });
});

/** Send a test to another department (e.g. ordered as X-ray, done in CT). */
workflowRoutes.post("/tasks/:id/move", async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ department: z.enum(ORDERABLE.filter((d) => d !== "pharmacy") as [Department, ...Department[]]) }));
  const t = await loadTaskForChange(c, c.req.param("id"));
  if (t.kind !== "test") throw new ApiError(422, "Only tests can be moved to another department");
  if (t.department === body.department) throw new ApiError(422, "It is already in that department");
  const ts = nowIso();
  // Back to "pending" and unassigned so the new department picks it up.
  const res = await db
    .prepare("UPDATE tasks SET department = ?, title = ?, status = 'pending', assigned_to = NULL, started_at = NULL, started_by = NULL, updated_at = ? WHERE id = ? AND status IN ('pending','in_progress')")
    .bind(body.department, DEPARTMENTS[body.department].en, ts, t.id)
    .run();
  if (!res.meta.changes) throw new ApiError(409, "Only tests not done yet can be moved");
  await db.batch([
    auditStmt(db, me.id, "task_move", "task", t.id, { from: t.department, to: body.department }),
    db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(ts, t.appointment_id),
  ]);
  return c.json({ ok: true });
});

/** Undo a wrong "done" while the visit is still open and not billed. */
workflowRoutes.post("/tasks/:id/reopen", async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  if (!can(c, "frontdesk.manage") && me.role !== "admin") throw new ApiError(403, "Only reception or the admin can reopen work");
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3, "Give the reason for reopening").max(300) }));
  const t = await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(c.req.param("id")).first<Task>();
  if (!t) throw new ApiError(404, "Task not found");
  await assertPatientAccess(c, t.patient_id);
  if (!["test", "pharmacy"].includes(t.kind)) throw new ApiError(422, "Only tests and pharmacy work can be reopened");
  await assertVisitOpen(db, t.appointment_id);
  const ts = nowIso();
  const res = await db
    .prepare(`UPDATE tasks SET status = 'in_progress', done_at = NULL, done_by = NULL, report_due = NULL, result_seen_at = NULL, started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ? AND status IN ${FINISHED_SQL}`)
    .bind(ts, ts, t.id)
    .run();
  if (!res.meta.changes) throw new ApiError(409, `This is ${t.status.replace("_", " ")}; only finished work can be reopened`);
  const a = await loadVisit(db, t.appointment_id);
  const stmts: D1PreparedStatement[] = [auditStmt(db, me.id, "task_reopen", "task", t.id, { reason: body.reason, was: t.status, amount: t.amount })];
  // Bring the patient back to the step the work belongs to.
  if (t.kind === "test" && ["pharmacy", "checkout"].includes(a.stage ?? "")) stmts.push(setStage(db, a.id, "tests"));
  else if (t.kind === "pharmacy" && a.stage === "checkout") stmts.push(setStage(db, a.id, "pharmacy"));
  else stmts.push(db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(ts, a.id));
  await db.batch(stmts);
  return c.json({ ok: true, stage: (await loadVisit(db, a.id)).stage });
});

/** The report for a sample taken earlier is ready: the task is done and the doctor is told. */
workflowRoutes.post("/tasks/:id/report-ready", async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, z.object({ note: z.string().max(1000).optional() }));
  const t = await loadTaskForChange(c, c.req.param("id"));
  const ts = nowIso();
  // done_at stays at the sample time (the work was done then); updated_at marks the report.
  const res = await db
    .prepare("UPDATE tasks SET status = 'done', result_note = COALESCE(?, result_note), result_seen_at = NULL, updated_at = ? WHERE id = ? AND status = 'awaiting_report'")
    .bind(body.note?.trim() || null, ts, t.id)
    .run();
  if (!res.meta.changes) throw new ApiError(409, "This report is not pending");
  const a = await loadVisit(db, t.appointment_id);
  const stmts: D1PreparedStatement[] = [
    auditStmt(db, me.id, "report_ready", "task", t.id),
    db.prepare("UPDATE appointments SET updated_at = ? WHERE id = ?").bind(ts, a.id),
  ];
  // Patient still in the clinic: tell reception so the report reaches the doctor.
  if (a.stage && a.stage !== "done") {
    stmts.push(
      db
        .prepare("INSERT INTO buzzes (id, from_user, target, message, appointment_id, created_at) VALUES (?, ?, 'reception', ?, ?, ?)")
        .bind(newId("bz"), me.id, `${a.patient_name} (${tokenLabel(a)}) की ${DEPARTMENTS[t.department]?.hi ?? t.department} रिपोर्ट तैयार · ${DEPARTMENTS[t.department]?.en ?? t.department} report ready`, a.id, ts),
    );
  }
  await db.batch(stmts);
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
  // One cabin at a time: not while another referred doctor (or the visit's doctor) has the patient.
  const busy = await db
    .prepare("SELECT u.name FROM tasks k JOIN users u ON u.id = k.assigned_to WHERE k.appointment_id = ? AND k.kind = 'consult' AND k.status = 'in_progress' AND k.id != ? AND k.assigned_to != ? LIMIT 1")
    .bind(a.id, t.id, me.id)
    .first<{ name: string }>();
  if (busy) throw new ApiError(409, `The patient is with ${busy.name} now`, "busy");
  if (a.stage === "with_doctor") throw new ApiError(409, `The patient is with ${a.doctor_name ?? "the doctor"} now`, "busy");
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
      /** Refer onward to another doctor. */
      consults: z.array(z.object({ doctorId: z.string().min(3), note: z.string().max(500).optional() })).max(5).default([]),
      pharmacyNow: z.boolean().default(false),
    }),
  );
  const t = await loadConsult(c);
  if (!["pending", "in_progress"].includes(t.status)) throw new ApiError(409, `Referral is ${t.status}`);
  const a = await loadVisit(db, t.appointment_id);
  const profile = await getProfile(db, t.assigned_to ?? me.id);
  const fee = profile?.fee_mode === "extra" && profile.fee && !body.waiveFee ? profile.fee : null;
  const ts = nowIso();
  const orders = await newOrdersOnly(db, a.id, body.orders);
  const tests = orders.filter((o) => o.department !== "pharmacy");
  const onward: { doctorId: string; name: string; note?: string }[] = [];
  for (const k of body.consults) {
    const d = await db.prepare("SELECT u.name FROM users u JOIN doctor_profiles p ON p.user_id = u.id WHERE u.id = ? AND u.active = 1").bind(k.doctorId).first<{ name: string }>();
    if (!d || k.doctorId === me.id || k.doctorId === t.assigned_to) throw new ApiError(422, "Choose another active doctor to refer to");
    const already = await db.prepare(`SELECT 1 FROM tasks WHERE appointment_id = ? AND kind = 'consult' AND assigned_to = ? AND status IN ${OPEN_SQL}`).bind(a.id, k.doctorId).first();
    if (!already) onward.push({ doctorId: k.doctorId, name: d.name, note: k.note });
  }
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("UPDATE tasks SET status = 'done', amount = ?, result_note = ?, done_at = ?, done_by = ?, updated_at = ? WHERE id = ? AND status IN ('pending','in_progress')")
      .bind(fee, body.waiveFee ? "Fee waived by doctor" : null, ts, me.id, ts, t.id),
    db.prepare("UPDATE appointments SET return_to_doctor = MAX(return_to_doctor, ?), updated_at = ? WHERE id = ?").bind(body.returnToReferrer ? 1 : 0, ts, a.id),
    auditStmt(db, me.id, "finish_referral", "task", t.id, { fee, orders: orders.map((o) => o.department), skipped: body.orders.length - orders.length, onward: onward.map((o) => o.doctorId) }),
  ];
  for (const k of onward) {
    stmts.push(
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, assigned_to, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'consult', 'consult', ?, ?, ?, 'pending', ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, k.name, k.note?.trim() || null, k.doctorId, me.id, ts, ts),
    );
  }
  const waitForTests = !body.pharmacyNow && (tests.length > 0 || onward.length > 0);
  if (body.pharmacyNow) stmts.push(db.prepare("UPDATE tasks SET status = 'pending', updated_at = ? WHERE appointment_id = ? AND kind = 'pharmacy' AND status = 'waiting'").bind(ts, a.id));
  for (const o of orders) {
    const pharmacy = o.department === "pharmacy";
    stmts.push(
      db
        .prepare(`INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, instructions, items, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(newId("tsk"), a.id, a.patient_id, pharmacy ? "pharmacy" : "test", o.department, pharmacy ? "Give medicines as prescribed" : DEPARTMENTS[o.department].en, o.instructions ?? (o.items?.length ? o.items.map(itemLabel).join(", ") : null), pharmacy ? null : await withRates(db, o.items), pharmacy && waitForTests ? "waiting" : "pending", me.id, ts, ts),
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
  if ((tests.length || onward.length) && a.stage !== "tests") await setStage(db, a.id, "tests").run();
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

workflowRoutes.get("/visits/:id/prescriptions/status", requirePermission("bookings.view"), async (c) => {
  await assertVisitAccess(c, c.req.param("id"));
  return c.json(await rxSendState(c.env.DB, c.req.param("id")));
});

workflowRoutes.post("/visits/:id/prescriptions/send", async (c) => {
  if (!can(c, "frontdesk.manage") && !can(c, "records.clinical")) throw new ApiError(403, "Not allowed");
  await assertVisitAccess(c, c.req.param("id"));
  // Sending again renews the patient's link (links work for 180 days from the last send).
  await c.env.DB.prepare("UPDATE prescriptions SET shared_at = ? WHERE appointment_id = ? AND status = 'final'").bind(nowIso(), c.req.param("id")).run();
  const result = await sendVisitPrescriptions(c.env, c.executionCtx, c.req.param("id"));
  await auditStmt(c.env.DB, c.get("user").id, "send_prescription", "appointment", c.req.param("id"), { result }).run();
  return c.json({ result });
});

/** Text and link for sending by hand from the reception phone (wa.me) when the automatic message can't go. */
workflowRoutes.get("/visits/:id/prescriptions/share", requirePermission("bookings.view"), async (c) => {
  const db = c.env.DB;
  const a = await loadVisit(db, c.req.param("id"));
  const access = await assertPatientAccess(c, a.patient_id);
  const rx = await db.prepare("SELECT id, share_token FROM prescriptions WHERE appointment_id = ? AND status = 'final' ORDER BY signed_at DESC LIMIT 1").bind(a.id).first<{ id: string; share_token: string }>();
  if (!rx) throw new ApiError(409, "No signed prescription yet");
  // Sharing again renews the link (it works for 180 days from the last share).
  await db.prepare("UPDATE prescriptions SET shared_at = ? WHERE appointment_id = ? AND status = 'final'").bind(nowIso(), a.id).run();
  const url = `${c.env.PUBLIC_SITE_URL}/rx?id=${rx.id}&t=${rx.share_token}`;
  const text = `नमस्ते ${a.patient_name.split(" ")[0]}, DSP Neuro Center से आपका पर्चा: ${url}\nYour prescription from DSP Neuro Center.`;
  const phone = access.hide.includes("contact") ? null : a.patient_phone;
  return c.json({ phone, url, text, waUrl: `https://wa.me/${phone ?? ""}?text=${encodeURIComponent(text)}` });
});
