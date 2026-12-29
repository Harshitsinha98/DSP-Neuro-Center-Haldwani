/**
 * Reminder queue. Rows are written when bookings/visits change and a cron
 * (every 15 min) sends whatever is due. Each row is re-checked right before
 * sending, so cancelled or already-booked follow-ups are skipped instead of
 * spamming the patient.
 */
import { addDays, displayMobile, formatDateLong, formatTimeFor, istNow, istToUtc, toMinutes, fromMinutes } from "@dsp/shared";
import type { Env } from "../env";
import { newId } from "../lib/crypto";
import { getSetting, getSettings, nowIso, type ServiceRow } from "../lib/db";
import { APPOINTMENT_SELECT, leaveFor, tokenLabel, type AppointmentView } from "./booking";
import { activeWhatsApp, sendTemplate, TEMPLATES, type ActiveWhatsApp, type NotificationKind } from "./whatsapp";
import { aheadOf, loadDay, queueForAppointment } from "./queue";

const MAX_ATTEMPTS = 3;

function insertStmt(
  db: D1Database,
  n: { kind: NotificationKind; patientId: string; phone: string; at: Date; appointmentId?: string | null; visitId?: string | null },
) {
  return db
    .prepare(
      `INSERT INTO notifications (id, kind, appointment_id, visit_id, patient_id, phone, scheduled_at, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
       ON CONFLICT DO UPDATE SET scheduled_at = excluded.scheduled_at, phone = excluded.phone,
         status = 'pending', attempts = 0, last_error = NULL`,
    )
    .bind(newId("ntf"), n.kind, n.appointmentId ?? null, n.visitId ?? null, n.patientId, n.phone, n.at.toISOString(), nowIso());
}

export async function scheduleAppointmentReminders(db: D1Database, appt: Pick<AppointmentView, "id" | "patient_id" | "patient_phone" | "date" | "slot_start" | "status">) {
  const r = await getSetting(db, "reminders");
  const now = Date.now() + 5 * 60_000;
  const stmts: D1PreparedStatement[] = [
    db.prepare("UPDATE notifications SET status = 'skipped', last_error = 'rescheduled' WHERE appointment_id = ? AND status = 'pending' AND kind IN ('reminder_day_before','reminder_same_day')").bind(appt.id),
  ];
  if (r.dayBeforeEnabled) {
    const at = istToUtc(addDays(appt.date, -1), r.dayBeforeAt);
    if (at.getTime() > now) stmts.push(insertStmt(db, { kind: "reminder_day_before", patientId: appt.patient_id, phone: appt.patient_phone, at, appointmentId: appt.id }));
  }
  if (r.sameDayEnabled) {
    const startMin = toMinutes(appt.slot_start) - r.sameDayHoursBefore * 60;
    const at = istToUtc(appt.date, fromMinutes(Math.max(7 * 60, startMin)));
    if (at.getTime() > now) stmts.push(insertStmt(db, { kind: "reminder_same_day", patientId: appt.patient_id, phone: appt.patient_phone, at, appointmentId: appt.id }));
  }
  await db.batch(stmts);
}

export async function cancelAppointmentNotifications(db: D1Database, appointmentId: string) {
  await db
    .prepare("UPDATE notifications SET status = 'skipped', last_error = 'appointment cancelled' WHERE appointment_id = ? AND status = 'pending'")
    .bind(appointmentId)
    .run();
}

export async function scheduleVisitFollowups(
  db: D1Database,
  visit: { id: string; patient_id: string; followup_date: string | null },
  phone: string,
) {
  const r = await getSetting(db, "reminders");
  const stmts: D1PreparedStatement[] = [
    db.prepare("UPDATE notifications SET status = 'skipped', last_error = 'follow-up changed' WHERE visit_id = ? AND status = 'pending'").bind(visit.id),
  ];
  if (visit.followup_date) {
    const now = Date.now() + 5 * 60_000;
    if (r.followupEnabled) {
      const at = istToUtc(addDays(visit.followup_date, -r.followupDaysBefore), "10:00");
      if (at.getTime() > now) stmts.push(insertStmt(db, { kind: "followup_due", patientId: visit.patient_id, phone, at, visitId: visit.id }));
    }
    if (r.followupMissedEnabled) {
      const at = istToUtc(addDays(visit.followup_date, r.followupMissedAfterDays), "11:00");
      if (at.getTime() > now) stmts.push(insertStmt(db, { kind: "followup_missed", patientId: visit.patient_id, phone, at, visitId: visit.id }));
    }
  }
  await db.batch(stmts);
}

export async function scheduleValidityReminder(db: D1Database, appt: AppointmentView) {
  const r = await getSetting(db, "reminders");
  if (!r.validityReminderEnabled || appt.is_followup || appt.service_code !== "OPD") return;
  const at = istToUtc(addDays(appt.date, r.validityDays - 1), "10:00");
  if (at.getTime() <= Date.now()) return;
  await insertStmt(db, { kind: "validity_ending", patientId: appt.patient_id, phone: appt.patient_phone, at, appointmentId: appt.id }).run();
}

/**
 * Tell the patient about a cancellation or a new time straight away.
 * Runs in the background so the request is not slowed down by Meta.
 */
export async function notifyChange(env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, kind: "booking_cancelled" | "booking_rescheduled", appt: Pick<AppointmentView, "id" | "patient_id" | "patient_phone">) {
  const db = env.DB;
  const ok = await db.prepare("SELECT whatsapp_opt_in FROM patients WHERE id = ?").bind(appt.patient_id).first<{ whatsapp_opt_in: number }>();
  if (!ok?.whatsapp_opt_in) return;
  await insertStmt(db, { kind, patientId: appt.patient_id, phone: appt.patient_phone, at: new Date(), appointmentId: appt.id }).run();
  const row = await db.prepare("SELECT id FROM notifications WHERE kind = ? AND appointment_id = ?").bind(kind, appt.id).first<{ id: string }>();
  if (row) ctx.waitUntil(sendNotificationNow(env, row.id).catch((err) => console.error(JSON.stringify({ msg: "notify_change_failed", kind, error: String(err) }))));
}

/**
 * After a patient goes in to the doctor, tell patients who have not reached
 * the clinic yet that their turn is near (once per booking).
 */
export async function notifyTurnSoon(env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, date: string) {
  const db = env.DB;
  const { reminders } = await getSettings(db, ["reminders"]);
  if (reminders.turnSoonEnabled === false || date !== istNow().date) return;
  const limit = reminders.turnSoonAhead ?? 3;
  const rows = await loadDay(db, date);
  const ids: string[] = [];
  for (const r of rows) {
    if (!["booked", "confirmed"].includes(r.status) || r.stage) continue;
    if (aheadOf(rows, r) > limit) continue;
    const ins = await db
      .prepare(
        `INSERT OR IGNORE INTO notifications (id, kind, appointment_id, visit_id, patient_id, phone, scheduled_at, status, created_at)
         SELECT ?, 'turn_soon', ?, NULL, ?, ?, ?, 'pending', ? WHERE EXISTS (SELECT 1 FROM patients WHERE id = ? AND whatsapp_opt_in = 1)`,
      )
      .bind(newId("ntf"), r.id, r.patient_id, r.patient_phone, nowIso(), nowIso(), r.patient_id)
      .run();
    if (ins.meta.changes) {
      const row = await db.prepare("SELECT id FROM notifications WHERE kind = 'turn_soon' AND appointment_id = ?").bind(r.id).first<{ id: string }>();
      if (row) ids.push(row.id);
    }
  }
  if (ids.length) ctx.waitUntil(Promise.allSettled(ids.map((id) => sendNotificationNow(env, id))));
}

/** Send the patient a link to the signed prescription. Returns why it was not sent, if so. */
export async function notifyPrescription(env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, appt: Pick<AppointmentView, "id" | "patient_id" | "patient_phone">) {
  const db = env.DB;
  const ok = await db.prepare("SELECT whatsapp_opt_in FROM patients WHERE id = ?").bind(appt.patient_id).first<{ whatsapp_opt_in: number }>();
  const reason = !ok?.whatsapp_opt_in ? "patient has not agreed to WhatsApp messages" : !(await activeWhatsApp(env).catch(() => null)) ? "WhatsApp is not connected" : null;
  await insertStmt(db, { kind: "prescription_ready", patientId: appt.patient_id, phone: appt.patient_phone, at: new Date(), appointmentId: appt.id }).run();
  if (reason) {
    // Keep a row so the desk can see why it wasn't sent and send it by hand.
    await db.prepare("UPDATE notifications SET status = 'skipped', last_error = ? WHERE kind = 'prescription_ready' AND appointment_id = ?").bind(reason, appt.id).run();
    return reason;
  }
  const row = await db.prepare("SELECT id FROM notifications WHERE kind = 'prescription_ready' AND appointment_id = ?").bind(appt.id).first<{ id: string }>();
  if (row) ctx.waitUntil(sendNotificationNow(env, row.id).catch((err) => console.error(JSON.stringify({ msg: "rx_send_failed", error: String(err) }))));
  return "sending";
}

/** Queue an immediate confirmation (used for bookings made by staff). */
export async function queueConfirmation(db: D1Database, appt: AppointmentView) {
  await insertStmt(db, { kind: "booking_confirmation", patientId: appt.patient_id, phone: appt.patient_phone, at: new Date(), appointmentId: appt.id }).run();
  const row = await db
    .prepare("SELECT id FROM notifications WHERE kind = 'booking_confirmation' AND appointment_id = ?")
    .bind(appt.id)
    .first<{ id: string }>();
  return row?.id ?? null;
}

type NotificationRow = {
  id: string;
  kind: NotificationKind;
  appointment_id: string | null;
  visit_id: string | null;
  patient_id: string;
  phone: string;
  attempts: number;
};

type Outcome = { skip: string } | { params: string[] };

async function buildMessage(env: Env, n: NotificationRow): Promise<Outcome> {
  const db = env.DB;
  const patient = await db
    .prepare("SELECT name, whatsapp_opt_in, archived FROM patients WHERE id = ?")
    .bind(n.patient_id)
    .first<{ name: string; whatsapp_opt_in: number; archived: number }>();
  if (!patient || patient.archived) return { skip: "patient archived" };
  if (!patient.whatsapp_opt_in) return { skip: "patient has not opted in to WhatsApp" };
  const firstName = patient.name.split(" ")[0] ?? patient.name;
  const bookUrl = `${env.PUBLIC_SITE_URL}/book?service=consultation`;

  if (n.appointment_id) {
    const a = await db.prepare(`${APPOINTMENT_SELECT} WHERE a.id = ?`).bind(n.appointment_id).first<AppointmentView>();
    if (!a) return { skip: "appointment missing" };
    // A reminder for a day the clinic or the doctor is closed would send the patient to a closed door;
    // reception decides (cancel all from Settings / Staff, or call them).
    if (n.kind === "reminder_day_before" || n.kind === "reminder_same_day") {
      if (await db.prepare("SELECT 1 FROM closures WHERE date = ?").bind(a.date).first()) return { skip: "clinic closed that day" };
      const svc = await db.prepare("SELECT * FROM services WHERE id = ?").bind(a.service_id).first<ServiceRow>();
      if (svc && (await leaveFor(db, svc, a.date)).length) return { skip: "doctor on leave that day" };
    }
    if (n.kind === "validity_ending") {
      const { reminders } = await getSettings(db, ["reminders"]);
      const until = addDays(a.date, reminders.validityDays);
      const booked = await db
        .prepare("SELECT 1 FROM appointments WHERE patient_id = ? AND date > ? AND status != 'cancelled' LIMIT 1")
        .bind(a.patient_id, a.date)
        .first();
      if (booked) return { skip: "patient already booked again" };
      return { params: [firstName, formatDateLong(until, "hi"), bookUrl] };
    }
    if (n.kind === "prescription_ready") {
      const rx = await db.prepare("SELECT id, share_token, status FROM prescriptions WHERE appointment_id = ? AND status = 'final' ORDER BY signed_at DESC LIMIT 1").bind(a.id).first<{ id: string; share_token: string; status: string }>();
      if (!rx || rx.status !== "final") return { skip: "prescription not signed" };
      return { params: [formatDateLong(a.date, "hi"), `${env.PUBLIC_SITE_URL}/rx?id=${rx.id}&t=${rx.share_token}`] };
    }
    if (n.kind === "turn_soon") {
      if (!["booked", "confirmed"].includes(a.status)) return { skip: "patient already at the clinic" };
      const q = await queueForAppointment(db, a.id);
      if (!q || !q.today || q.state !== "waiting") return { skip: "no longer waiting" };
      return { params: [tokenLabel(a), q.ahead === 0 ? "कोई नहीं, आप अगले हैं" : String(q.ahead)] };
    }
    if (n.kind === "booking_cancelled") {
      if (a.status !== "cancelled") return { skip: "booking is active again" };
      return { params: [`${formatDateLong(a.date, "hi")}, ${formatTimeFor(a.slot_start, "hi")}`, tokenLabel(a)] };
    }
    if (!["booked", "confirmed"].includes(a.status)) return { skip: `appointment is ${a.status}` };
    if (istToUtc(a.date, a.slot_start).getTime() < Date.now()) return { skip: "appointment time passed" };
    const when = formatDateLong(a.date, "hi");
    const time = formatTimeFor(a.slot_start, "hi");
    if (n.kind === "booking_rescheduled") return { params: [`${when}, ${time}`, tokenLabel(a)] };
    if (n.kind === "booking_confirmation") return { params: [`${when}, ${time}`, tokenLabel(a)] };
    if (n.kind === "reminder_day_before") return { params: [time, tokenLabel(a)] };
    if (n.kind === "reminder_same_day") return { params: [time, tokenLabel(a)] };
  }

  if (n.visit_id) {
    const v = await db.prepare("SELECT date, followup_date FROM visits WHERE id = ?").bind(n.visit_id).first<{ date: string; followup_date: string | null }>();
    if (!v?.followup_date) return { skip: "follow-up removed" };
    const laterBooking = await db
      .prepare("SELECT 1 FROM appointments WHERE patient_id = ? AND date > ? AND status IN ('booked','confirmed','arrived','in_consultation','completed') LIMIT 1")
      .bind(n.patient_id, v.date)
      .first();
    if (laterBooking) return { skip: "patient already booked the follow-up" };
    if (n.kind === "followup_due") return { params: [firstName, formatDateLong(v.followup_date, "hi"), bookUrl] };
    if (n.kind === "followup_missed") {
      const { clinic } = await getSettings(db, ["clinic"]);
      return { params: [firstName, formatDateLong(v.followup_date, "hi"), bookUrl, displayMobile(clinic.appointmentPhone)] };
    }
  }
  return { skip: "nothing to send" };
}

async function deliver(env: Env, wa: ActiveWhatsApp | null, n: NotificationRow) {
  const db = env.DB;
  const claimed = await db
    .prepare("UPDATE notifications SET status = 'sending', attempts = attempts + 1 WHERE id = ? AND status = 'pending' RETURNING attempts")
    .bind(n.id)
    .first<{ attempts: number }>();
  if (!claimed) return "busy";
  if (!wa) {
    await db.prepare("UPDATE notifications SET status = 'skipped', last_error = 'WhatsApp not connected' WHERE id = ?").bind(n.id).run();
    return "skipped";
  }
  try {
    const outcome = await buildMessage(env, n);
    if ("skip" in outcome) {
      await db.prepare("UPDATE notifications SET status = 'skipped', last_error = ? WHERE id = ?").bind(outcome.skip, n.id).run();
      return "skipped";
    }
    const providerId = await sendTemplate(wa, env, n.phone, TEMPLATES[n.kind].name, outcome.params);
    await db
      .prepare("UPDATE notifications SET status = 'sent', provider_id = ?, sent_at = ?, last_error = NULL WHERE id = ?")
      .bind(providerId, nowIso(), n.id)
      .run();
    return "sent";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const retry = claimed.attempts < MAX_ATTEMPTS;
    await db
      .prepare("UPDATE notifications SET status = ?, last_error = ?, scheduled_at = ? WHERE id = ?")
      .bind(retry ? "pending" : "failed", message.slice(0, 500), new Date(Date.now() + 15 * 60_000).toISOString(), n.id)
      .run();
    return retry ? "retry" : "failed";
  }
}

export async function sendNotificationNow(env: Env, id: string) {
  const n = await env.DB.prepare("SELECT id, kind, appointment_id, visit_id, patient_id, phone, attempts FROM notifications WHERE id = ?")
    .bind(id)
    .first<NotificationRow>();
  if (!n) return "missing";
  return deliver(env, await activeWhatsApp(env), n);
}

export async function processDueNotifications(env: Env) {
  const db = env.DB;
  await db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('cron', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(JSON.stringify({ lastRun: nowIso() }), nowIso())
    .run();
  // Recover rows left in "sending" by a crashed run.
  await db
    .prepare("UPDATE notifications SET status = 'pending' WHERE status = 'sending' AND scheduled_at < ?")
    .bind(new Date(Date.now() - 30 * 60_000).toISOString())
    .run();
  const { results } = await db
    .prepare(
      "SELECT id, kind, appointment_id, visit_id, patient_id, phone, attempts FROM notifications WHERE status = 'pending' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 40",
    )
    .bind(nowIso())
    .all<NotificationRow>();
  if (results.length === 0) return { processed: 0 };
  const wa = await activeWhatsApp(env).catch(() => null);
  const tally: Record<string, number> = {};
  for (const n of results) {
    const r = await deliver(env, wa, n);
    tally[r] = (tally[r] ?? 0) + 1;
  }
  return { processed: results.length, ...tally, at: istNow() };
}
