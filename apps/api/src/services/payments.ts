import type { Env } from "../env";
import { getSettings, nowIso, type ServiceRow } from "../lib/db";
import type { AppointmentView } from "./booking";
import { razorpayReady } from "./razorpay";

/** Amount the patient can pay online for this booking, or null if online payment does not apply. */
export async function payableOnline(env: Env, a: AppointmentView): Promise<number | null> {
  const { display } = await getSettings(env.DB, ["display"]);
  if (!display.onlinePayment || !(await razorpayReady(env))) return null;
  if (!["booked", "confirmed", "arrived"].includes(a.status) || a.is_followup) return null;
  const svc = await env.DB.prepare("SELECT category, fee FROM services WHERE id = ?").bind(a.service_id).first<Pick<ServiceRow, "category" | "fee">>();
  if (!svc || svc.category !== "consultation" || !svc.fee) return null;
  return svc.fee;
}

export async function paidOnline(db: D1Database, appointmentId: string) {
  const row = await db.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE appointment_id = ? AND status = 'paid'").bind(appointmentId).first<{ n: number }>();
  return row?.n ?? 0;
}

/** Idempotent: safe to call from both the browser callback and the webhook. */
export async function markPaid(db: D1Database, orderId: string, paymentId: string, method: string | null) {
  const ts = nowIso();
  const res = await db
    .prepare("UPDATE payments SET status = 'paid', payment_id = ?, method = COALESCE(?, method), paid_at = ?, updated_at = ? WHERE order_id = ? AND status IN ('created','failed')")
    .bind(paymentId, method, ts, ts, orderId)
    .run();
  if (res.meta.changes) {
    // Paying proves the patient is real: confirm the booking.
    await db
      .prepare(
        `UPDATE appointments SET status = 'confirmed', verified_at = COALESCE(verified_at, ?), status_changed_at = ?, updated_at = ?
         WHERE status = 'booked' AND id = (SELECT appointment_id FROM payments WHERE order_id = ?)`,
      )
      .bind(ts, ts, ts, orderId)
      .run();
  }
  return res.meta.changes > 0;
}
