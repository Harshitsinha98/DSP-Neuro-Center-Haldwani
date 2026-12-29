/**
 * Live doctor queue for one day: who is in the cabin, who is next, and how
 * long a given patient will roughly wait. Used by the waiting-room TV, the
 * patient's booking page and the "your turn is coming" WhatsApp message.
 */
import { fromMinutes, istNow, toMinutes } from "@dsp/shared";
import type { Env } from "../env";
import { auditStmt, getSettings, nowIso, rulesForService, type ServiceRow } from "../lib/db";
import { tokenLabel } from "./booking";

type QRow = {
  id: string;
  service_id: string;
  service_code: string;
  token_no: number;
  slot_start: string;
  status: string;
  stage: string | null;
  patient_id: string;
  patient_phone: string;
  sent_to_doctor_at: string | null;
  priority: number;
  /** The visit's doctor (visit, else service). NULL = general OPD, any doctor. */
  doctor_id: string | null;
};

const WAITING_STAGES = [null, "arrived", "vitals", "vitals_done", "ready", "review"];

/** Today's open visits; priority (emergency) patients first, then by slot and token. */
export async function loadDay(db: D1Database, date: string) {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.service_id, s.code AS service_code, a.token_no, a.slot_start, a.status, a.stage, a.patient_id, p.phone AS patient_phone, a.sent_to_doctor_at,
              a.priority, COALESCE(a.doctor_id, s.doctor_id) AS doctor_id
       FROM appointments a JOIN services s ON s.id = a.service_id JOIN patients p ON p.id = a.patient_id
       WHERE a.date = ? AND a.status NOT IN ('cancelled','no_show','completed') ORDER BY a.priority DESC, a.slot_start, a.token_no`,
    )
    .bind(date)
    .all<QRow>();
  return results;
}

const isWithDoctor = (r: QRow) => r.stage === "with_doctor" || (!r.stage && r.status === "in_consultation");
const isWaiting = (r: QRow) => !isWithDoctor(r) && WAITING_STAGES.includes(r.stage);
/**
 * Same doctor's line: when two doctors share one service, a patient waits only
 * for their own doctor. General OPD (no doctor) can go to either, so it counts.
 */
const sameDoctor = (a: QRow, b: QRow) => !a.doctor_id || !b.doctor_id || a.doctor_id === b.doctor_id;

/** Patients waiting for the same doctor queue ahead of `me` (priority and returning-with-reports go first). */
export function aheadOf(rows: QRow[], me: QRow) {
  const sameQueue = rows.filter((r) => r.service_id === me.service_id && r.id !== me.id && isWaiting(r) && sameDoctor(r, me));
  const key = (r: QRow) => `${r.priority ? 0 : 1}-${r.slot_start}-${String(r.token_no).padStart(4, "0")}`;
  return sameQueue.filter((r) => r.stage === "review" || key(r) < key(me)).length;
}

export async function minutesPerPatient(db: D1Database, serviceId: string) {
  const s = await getSettings(db, ["slot_rules"]);
  const svc = await db.prepare("SELECT * FROM services WHERE id = ?").bind(serviceId).first<ServiceRow>();
  const rules = svc ? rulesForService(s.slot_rules, svc) : s.slot_rules;
  return Math.max(3, Math.round(rules.slotMinutes / rules.patientsPerSlot));
}

export async function queueForAppointment(db: D1Database, id: string) {
  const a = await db
    .prepare("SELECT a.id, a.date, a.service_id, a.slot_start, a.token_no, a.status, a.stage, s.code AS service_code FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.id = ?")
    .bind(id)
    .first<QRow & { date: string }>();
  if (!a) return null;
  const now = istNow();
  if (a.date !== now.date) return { today: false as const, date: a.date };
  const rows = await loadDay(db, a.date);
  const me = rows.find((r) => r.id === a.id);
  const serving = rows.filter((r) => r.service_id === a.service_id && isWithDoctor(r) && (!me || sameDoctor(r, me))).map(tokenLabel);
  if (!me) return { today: true as const, state: "closed" as const, status: a.status, nowServing: serving };
  if (isWithDoctor(me)) return { today: true as const, state: "your_turn" as const, nowServing: serving };
  if (!isWaiting(me)) return { today: true as const, state: "after_doctor" as const, stage: me.stage, nowServing: serving };
  const ahead = aheadOf(rows, me);
  const per = await minutesPerPatient(db, a.service_id);
  const etaMin = ahead * per + (serving.length ? Math.round(per / 2) : 0);
  const expected = Math.max(now.minutes + etaMin, toMinutes(a.slot_start));
  return {
    today: true as const,
    state: "waiting" as const,
    arrived: me.status === "arrived" || Boolean(me.stage),
    ahead,
    etaMin,
    expectedAt: fromMinutes(Math.min(expected, 23 * 60 + 59)),
    nowServing: serving,
  };
}

/**
 * Nightly (first cron run after 23:00 IST): bookings from earlier days that
 * never arrived become no-shows. No WhatsApp is sent. Safe to run again: it
 * only touches bookings still booked/confirmed, and it records the day it ran.
 */
export async function sweepNoShows(env: Env, at = new Date()) {
  const db = env.DB;
  const now = istNow(at);
  if (now.minutes < 23 * 60) return { skipped: "before 23:00 IST" };
  const last = await db.prepare("SELECT value FROM settings WHERE key = 'noshow_sweep'").first<{ value: string }>();
  if (last && (JSON.parse(last.value) as { date?: string }).date === now.date) return { skipped: "already ran today" };
  return markNoShows(db, now.date);
}

/** Bookings dated before `today` still booked/confirmed → no_show (audit row each). */
export async function markNoShows(db: D1Database, today: string) {
  const ts = nowIso();
  const { results } = await db
    .prepare("UPDATE appointments SET status = 'no_show', status_changed_at = ?, updated_at = ? WHERE date < ? AND status IN ('booked','confirmed') AND stage IS NULL RETURNING id")
    .bind(ts, ts, today)
    .all<{ id: string }>();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('noshow_sweep', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(JSON.stringify({ date: today, marked: results.length }), ts),
  ];
  for (const r of results) {
    stmts.push(auditStmt(db, null, "auto_no_show", "appointment", r.id, { by: "nightly" }));
    // Pending reminders for these old bookings will never be sent.
    stmts.push(db.prepare("UPDATE notifications SET status = 'skipped', last_error = 'no-show' WHERE appointment_id = ? AND status = 'pending'").bind(r.id));
  }
  // D1 batches are limited in size; a clinic marks a handful a night, but chunk to be safe.
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return { marked: results.length };
}
