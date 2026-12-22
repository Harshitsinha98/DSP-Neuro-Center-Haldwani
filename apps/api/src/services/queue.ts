/**
 * Live doctor queue for one day: who is in the cabin, who is next, and how
 * long a given patient will roughly wait. Used by the waiting-room TV, the
 * patient's booking page and the "your turn is coming" WhatsApp message.
 */
import { fromMinutes, istNow, toMinutes } from "@dsp/shared";
import { getSettings, rulesForService, type ServiceRow } from "../lib/db";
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
};

const WAITING_STAGES = [null, "arrived", "vitals", "vitals_done", "ready", "review"];

export async function loadDay(db: D1Database, date: string) {
  const { results } = await db
    .prepare(
      `SELECT a.id, a.service_id, s.code AS service_code, a.token_no, a.slot_start, a.status, a.stage, a.patient_id, p.phone AS patient_phone, a.sent_to_doctor_at
       FROM appointments a JOIN services s ON s.id = a.service_id JOIN patients p ON p.id = a.patient_id
       WHERE a.date = ? AND a.status NOT IN ('cancelled','no_show','completed') ORDER BY a.slot_start, a.token_no`,
    )
    .bind(date)
    .all<QRow>();
  return results;
}

const isWithDoctor = (r: QRow) => r.stage === "with_doctor" || (!r.stage && r.status === "in_consultation");
const isWaiting = (r: QRow) => !isWithDoctor(r) && WAITING_STAGES.includes(r.stage);

/** Patients waiting for the same doctor queue ahead of `me` (returning-with-reports go first). */
export function aheadOf(rows: QRow[], me: QRow) {
  const sameQueue = rows.filter((r) => r.service_id === me.service_id && r.id !== me.id && isWaiting(r));
  const key = (r: QRow) => `${r.slot_start}-${String(r.token_no).padStart(4, "0")}`;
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
  const serving = rows.filter((r) => r.service_id === a.service_id && isWithDoctor(r)).map(tokenLabel);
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
