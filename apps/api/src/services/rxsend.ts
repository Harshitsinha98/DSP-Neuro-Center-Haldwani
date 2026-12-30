/**
 * When the patient gets their prescription on WhatsApp.
 *
 * One message per visit, sent once every doctor seeing the patient that day
 * has finished: no open referral to another doctor, no unsigned prescription,
 * and the patient is no longer in a doctor's cabin. The link shows all of the
 * visit's prescriptions. If a prescription is changed after it was sent, the
 * patient gets the updated link.
 *
 * Nobody has to remember to send it: the cron sweep sends anything still
 * waiting 90 minutes after signing, or after 7 pm, even if the visit was never
 * moved on at the desk.
 */
import { istNow } from "@dsp/shared";
import type { Env } from "../env";
import { nowIso } from "../lib/db";
import { notifyPrescription } from "./notifications";

type Ctx = { waitUntil(p: Promise<unknown>): void };
const IN_CABIN = ["ready", "with_doctor", "review"];

export type RxSendState = {
  finals: number;
  drafts: number;
  unsent: number; // final prescriptions whose latest version hasn't gone out
  openConsults: number;
  stage: string | null;
  waStatus: string | null;
  waError: string | null;
  sentAt: string | null;
};

export async function rxSendState(db: D1Database, apptId: string): Promise<RxSendState> {
  const r = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM prescriptions WHERE appointment_id = a.id AND status = 'final') AS finals,
         (SELECT COUNT(*) FROM prescriptions WHERE appointment_id = a.id AND status = 'draft') AS drafts,
         (SELECT COUNT(*) FROM prescriptions WHERE appointment_id = a.id AND status = 'final' AND wa_mode != 'off' AND version > wa_sent_version) AS unsent,
         (SELECT COUNT(*) FROM tasks WHERE appointment_id = a.id AND kind = 'consult' AND status IN ('waiting','pending','in_progress')) AS openConsults,
         a.stage AS stage,
         n.status AS waStatus, n.last_error AS waError, n.sent_at AS sentAt
       FROM appointments a LEFT JOIN notifications n ON n.kind = 'prescription_ready' AND n.appointment_id = a.id
       WHERE a.id = ?`,
    )
    .bind(apptId)
    .first<RxSendState>();
  return r ?? { finals: 0, drafts: 0, unsent: 0, openConsults: 0, stage: null, waStatus: null, waError: null, sentAt: null };
}

/** Consultations for this visit are over and something is waiting to be sent. */
export function readyToSend(s: RxSendState) {
  return s.unsent > 0 && s.drafts === 0 && s.openConsults === 0 && !IN_CABIN.includes(s.stage ?? "");
}

/** Send now (manual, "now" mode, or the sweep). Marks every final prescription of the visit as sent. */
export async function sendVisitPrescriptions(env: Env, ctx: Ctx, apptId: string) {
  const db = env.DB;
  const appt = await db
    .prepare("SELECT a.id, a.patient_id, p.phone AS patient_phone FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.id = ?")
    .bind(apptId)
    .first<{ id: string; patient_id: string; patient_phone: string }>();
  if (!appt) return "visit not found";
  const finals = await db.prepare("SELECT COUNT(*) AS n FROM prescriptions WHERE appointment_id = ? AND status = 'final'").bind(apptId).first<{ n: number }>();
  if (!finals?.n) return "no signed prescription";
  const result = await notifyPrescription(env, ctx, appt);
  await db.prepare("UPDATE prescriptions SET wa_sent_version = version WHERE appointment_id = ? AND status = 'final' AND wa_mode != 'off'").bind(apptId).run();
  return result;
}

/** Called whenever a visit moves on (doctor finishes, test done, bill made). */
export async function maybeSendPrescriptions(env: Env, ctx: Ctx, apptId: string) {
  const s = await rxSendState(env.DB, apptId);
  if (!readyToSend(s)) return null;
  return sendVisitPrescriptions(env, ctx, apptId);
}

/** Cron safety net for the last two days. */
export async function sweepPrescriptions(env: Env, ctx: Ctx) {
  const db = env.DB;
  const now = istNow();
  const late = now.minutes >= 19 * 60;
  const { results } = await db
    .prepare(
      `SELECT DISTINCT r.appointment_id AS id, MAX(r.signed_at) AS signed FROM prescriptions r
       WHERE r.status = 'final' AND r.wa_mode = 'auto' AND r.version > r.wa_sent_version AND r.signed_at > ?
       GROUP BY r.appointment_id`,
    )
    .bind(new Date(Date.now() - 48 * 3600_000).toISOString())
    .all<{ id: string; signed: string }>();
  let sent = 0;
  for (const r of results) {
    const s = await rxSendState(db, r.id);
    const stale = Date.now() - new Date(r.signed).getTime() > 90 * 60_000;
    // A doctor still writing (draft) or a patient still in a cabin holds the message,
    // unless it has waited too long or the clinic day is over.
    if (readyToSend(s) || ((stale || late) && s.unsent > 0)) {
      await sendVisitPrescriptions(env, ctx, r.id);
      sent++;
    }
  }
  return { checked: results.length, sent, at: nowIso() };
}
