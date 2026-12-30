/**
 * A doctor's days off. On those days the doctor's OPD is closed for online
 * booking (services/booking.ts loadDayPlan); staff are warned but may still
 * book. The rest of the clinic (X-ray, tests) stays open. Mounted at /api/doctors.
 */
import { isDate, istNow } from "@dsp/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { cancelBookings } from "../services/booking";

export const leaveRoutes = new Hono<AppEnv>();

/** Upcoming bookings that belong to this doctor on a day: the visit's doctor, else the service's, else the primary doctor for consultations. */
const AFFECTED_SQL = `SELECT a.id FROM appointments a JOIN services s ON s.id = a.service_id
  WHERE a.date = ?2 AND a.status IN ('booked','confirmed')
    AND (a.doctor_id = ?1 OR (a.doctor_id IS NULL AND (s.doctor_id = ?1 OR (s.doctor_id IS NULL AND s.category = 'consultation'
         AND ?1 = (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1))))) ORDER BY a.slot_start, a.token_no`;

export async function bookingsOnLeave(db: D1Database, doctorId: string, date: string): Promise<string[]> {
  // ?1 is the doctor, ?2 the date.
  const { results } = await db.prepare(AFFECTED_SQL).bind(doctorId, date).all<{ id: string }>();
  return results.map((r) => r.id);
}

async function loadDoctor(c: Context<AppEnv>, write: boolean) {
  const id = c.req.param("id")!;
  const me = c.get("user");
  if (write && !can(c, "staff.manage") && me.id !== id) throw new ApiError(403, "Only the admin or the doctor can change leave days");
  const d = await c.env.DB.prepare("SELECT u.id, u.name FROM users u JOIN doctor_profiles p ON p.user_id = u.id WHERE u.id = ?").bind(id).first<{ id: string; name: string }>();
  if (!d) throw new ApiError(404, "Doctor not found");
  return d;
}

leaveRoutes.get("/:id/leave", requirePermission("bookings.view"), async (c) => {
  const d = await loadDoctor(c, false);
  const db = c.env.DB;
  const { results } = await db
    .prepare("SELECT date, reason, created_at FROM doctor_leave WHERE doctor_id = ? AND date >= ? ORDER BY date")
    .bind(d.id, istNow().date)
    .all<{ date: string; reason: string | null; created_at: string }>();
  const leave = [];
  for (const r of results) leave.push({ ...r, bookings: (await bookingsOnLeave(db, d.id, r.date)).length });
  return c.json({ doctor: d, leave });
});

leaveRoutes.post("/:id/leave", async (c) => {
  const d = await loadDoctor(c, true);
  const me = c.get("user");
  const body = await readJson(c, z.object({ dates: z.array(z.string().refine(isDate, "Invalid date")).min(1).max(60), reason: z.string().trim().max(80).optional() }));
  const today = istNow().date;
  const dates = [...new Set(body.dates)].sort();
  if (dates.some((x) => x < today)) throw new ApiError(422, "Leave can only be added for today or later");
  const db = c.env.DB;
  const ts = nowIso();
  await db.batch([
    ...dates.map((date) =>
      db
        .prepare("INSERT INTO doctor_leave (doctor_id, date, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(doctor_id, date) DO UPDATE SET reason = excluded.reason")
        .bind(d.id, date, body.reason || null, me.id, ts),
    ),
    auditStmt(db, me.id, "create", "doctor_leave", d.id, { dates, reason: body.reason }),
  ]);
  const affected = [];
  for (const date of dates) {
    const n = (await bookingsOnLeave(db, d.id, date)).length;
    if (n) affected.push({ date, bookings: n });
  }
  return c.json({ ok: true, affected });
});

leaveRoutes.delete("/:id/leave/:date", async (c) => {
  const d = await loadDoctor(c, true);
  const me = c.get("user");
  const date = c.req.param("date");
  const db = c.env.DB;
  const res = await db.batch([db.prepare("DELETE FROM doctor_leave WHERE doctor_id = ? AND date = ?").bind(d.id, date), auditStmt(db, me.id, "delete", "doctor_leave", d.id, { date })]);
  if (!res[0]!.meta.changes) throw new ApiError(404, "No leave on this day");
  return c.json({ ok: true });
});

/** Cancel the doctor's bookings on a leave day and send each patient the cancellation WhatsApp. */
leaveRoutes.post("/:id/leave/:date/cancel-bookings", async (c) => {
  const d = await loadDoctor(c, true);
  if (!can(c, "bookings.manage")) throw new ApiError(403, "You cannot cancel bookings");
  const date = c.req.param("date");
  const db = c.env.DB;
  if (!(await db.prepare("SELECT 1 FROM doctor_leave WHERE doctor_id = ? AND date = ?").bind(d.id, date).first())) throw new ApiError(404, "No leave on this day");
  const ids = await bookingsOnLeave(db, d.id, date);
  const r = await cancelBookings(c.env, c.executionCtx, ids, "Doctor on leave", c.get("user").id);
  return c.json({ ok: true, ...r });
});
