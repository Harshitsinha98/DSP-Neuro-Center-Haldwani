import { BOOKING_SOURCES, GENDERS, STATUS_FLOW, isDate, isTime, istNow, normalizeIndianMobile, type AppointmentStatus } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../lib/auth";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { APPOINTMENT_SELECT, createAppointment, findOrCreatePatient, getAppointment, getService, loadDayPlan, tokenLabel, type AppointmentView } from "../services/booking";
import { cancelAppointmentNotifications, notifyChange, queueConfirmation, scheduleAppointmentReminders, scheduleValidityReminder, sendNotificationNow } from "../services/notifications";

export const appointmentRoutes = new Hono<AppEnv>();

function view(a: AppointmentView) {
  const { manage_token: _secret, ...rest } = a;
  return { ...rest, token: tokenLabel(a) };
}

appointmentRoutes.get("/", requirePermission("bookings.view"), async (c) => {
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const service = c.req.query("service");
  const { results } = await c.env.DB.prepare(
    `${APPOINTMENT_SELECT} WHERE a.date = ? ${service ? "AND a.service_id = ?" : ""} ORDER BY a.slot_start, a.token_no`,
  )
    .bind(...(service ? [date, service] : [date]))
    .all<AppointmentView>();
  return c.json({ date, appointments: results.map(view) });
});

/** Upcoming online bookings that are not verified yet, so reception can call them. */
appointmentRoutes.get("/unverified", requirePermission("bookings.view"), async (c) => {
  const { results } = await c.env.DB.prepare(
    `${APPOINTMENT_SELECT} WHERE a.status = 'booked' AND a.date >= ? ORDER BY a.date, a.slot_start LIMIT 100`,
  )
    .bind(istNow().date)
    .all<AppointmentView>();
  return c.json({ appointments: results.map(view) });
});

appointmentRoutes.get("/plan", requirePermission("bookings.view"), async (c) => {
  const date = c.req.query("date") ?? istNow().date;
  const serviceId = c.req.query("service");
  if (!isDate(date) || !serviceId) throw new ApiError(422, "date and service are required");
  const service = await getService(c.env.DB, serviceId);
  const { plan, rules } = await loadDayPlan(c.env.DB, service, date, { leadMinutes: -24 * 60 });
  return c.json({ plan, rules });
});

const createSchema = z.object({
  serviceId: z.string(),
  date: z.string().refine(isDate),
  slot: z.string().refine(isTime),
  patientId: z.string().optional(),
  patient: z
    .object({
      name: z.string().trim().min(2).max(80),
      phone: z.string().min(10).max(16),
      age: z.coerce.number().int().min(0).max(120).nullable().optional(),
      gender: z.enum(GENDERS).nullable().optional(),
    })
    .optional(),
  source: z.enum(BOOKING_SOURCES).default("phone"),
  complaint: z.string().trim().max(500).nullable().optional(),
  referred: z.boolean().optional(),
  whatsappOptIn: z.boolean().default(false),
  sendConfirmation: z.boolean().default(false),
  overbook: z.boolean().default(false),
});

appointmentRoutes.post("/", requirePermission("bookings.manage"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, createSchema);
  const db = c.env.DB;
  const service = await getService(db, body.serviceId);

  let patientId = body.patientId;
  if (!patientId) {
    if (!body.patient) throw new ApiError(422, "Choose a patient or enter patient details");
    const phone = normalizeIndianMobile(body.patient.phone);
    if (!phone) throw new ApiError(422, "patient.phone: Enter a valid mobile number");
    patientId = (await findOrCreatePatient(db, { ...body.patient, phone }, me.id)).id;
  } else if (!(await db.prepare("SELECT 1 FROM patients WHERE id = ?").bind(patientId).first())) {
    throw new ApiError(404, "Patient not found");
  }
  if (body.whatsappOptIn) {
    await db.prepare("UPDATE patients SET whatsapp_opt_in = 1, whatsapp_opt_in_at = ? WHERE id = ?").bind(nowIso(), patientId).run();
  }

  const appt = await createAppointment(db, {
    service,
    date: body.date,
    slotStart: body.slot,
    patientId,
    source: body.source,
    complaint: body.complaint,
    referred: body.referred,
    createdBy: me.id,
    verified: true,
    allowOverbook: body.overbook,
    ignoreLeadTime: true,
  });
  if (body.source === "walk_in" && body.date === istNow().date) {
    await db.prepare("UPDATE appointments SET status = 'arrived', stage = 'arrived', stage_at = ?, status_changed_at = ? WHERE id = ?").bind(nowIso(), nowIso(), appt.id).run();
  }
  await auditStmt(db, me.id, "create", "appointment", appt.id, { source: body.source }).run();

  let confirmation: string | null = null;
  if (body.sendConfirmation && body.whatsappOptIn) {
    const id = await queueConfirmation(db, appt);
    if (id) confirmation = await sendNotificationNow(c.env, id);
  }
  return c.json({ appointment: view(await getAppointment(db, appt.id)), confirmation }, 201);
});

appointmentRoutes.patch("/:id/status", requirePermission("bookings.manage"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, z.object({ status: z.enum(Object.keys(STATUS_FLOW) as [AppointmentStatus, ...AppointmentStatus[]]), reason: z.string().max(200).optional() }));
  const db = c.env.DB;
  const appt = await getAppointment(db, c.req.param("id"));
  const allowed = STATUS_FLOW[appt.status as AppointmentStatus] ?? [];
  if (!allowed.includes(body.status)) throw new ApiError(409, `Cannot move a ${appt.status} booking to ${body.status}`);
  const ts = nowIso();
  const verified = body.status === "confirmed" && !appt.verified_at ? ts : appt.verified_at;
  await db.batch([
    db
      .prepare(
        `UPDATE appointments SET status = ?, verified_at = ?, cancelled_reason = ?, status_changed_at = ?, updated_at = ?,
           stage = CASE ? WHEN 'arrived' THEN COALESCE(stage, 'arrived') WHEN 'in_consultation' THEN 'with_doctor' WHEN 'completed' THEN 'done' ELSE stage END,
           stage_at = ? WHERE id = ?`,
      )
      .bind(body.status, verified, body.status === "cancelled" ? (body.reason ?? "staff") : null, ts, ts, body.status, ts, appt.id),
    auditStmt(db, me.id, "status", "appointment", appt.id, { from: appt.status, to: body.status, reason: body.reason }),
  ]);
  const updated = await getAppointment(db, appt.id);
  if (body.status === "cancelled" || body.status === "no_show") await cancelAppointmentNotifications(db, appt.id);
  if (body.status === "cancelled") await db.prepare("UPDATE payments SET status = 'refund_due', updated_at = ? WHERE appointment_id = ? AND status = 'paid'").bind(ts, appt.id).run();
  if (body.status === "cancelled") await notifyChange(c.env, c.executionCtx, "booking_cancelled", updated);
  if (body.status === "booked") await scheduleAppointmentReminders(db, updated);
  if (body.status === "completed") await scheduleValidityReminder(db, updated);
  return c.json({ appointment: view(updated) });
});

appointmentRoutes.patch("/:id/reschedule", requirePermission("bookings.manage"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, z.object({ date: z.string().refine(isDate), slot: z.string().refine(isTime), overbook: z.boolean().default(false) }));
  const db = c.env.DB;
  const appt = await getAppointment(db, c.req.param("id"));
  if (!["booked", "confirmed"].includes(appt.status)) throw new ApiError(409, "Only upcoming bookings can be rescheduled");
  const service = await getService(db, appt.service_id);
  const fresh = await createAppointment(db, {
    service,
    date: body.date,
    slotStart: body.slot,
    patientId: appt.patient_id,
    source: appt.source as any,
    complaint: appt.complaint,
    referred: appt.referred === 1,
    createdBy: me.id,
    verified: Boolean(appt.verified_at),
    allowOverbook: body.overbook,
    ignoreLeadTime: true,
  });
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE appointments SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(ts, fresh.id),
    db
      .prepare("UPDATE appointments SET date = ?, slot_start = ?, slot_end = ?, token_no = ?, updated_at = ? WHERE id = ?")
      .bind(fresh.date, fresh.slot_start, fresh.slot_end, fresh.token_no, ts, appt.id),
    db.prepare("DELETE FROM notifications WHERE appointment_id = ?").bind(fresh.id),
    db.prepare("DELETE FROM appointments WHERE id = ?").bind(fresh.id),
    auditStmt(db, me.id, "reschedule", "appointment", appt.id, { from: `${appt.date} ${appt.slot_start}`, to: `${fresh.date} ${fresh.slot_start}` }),
  ]);
  const moved = await getAppointment(db, appt.id);
  await scheduleAppointmentReminders(db, moved);
  await notifyChange(c.env, c.executionCtx, "booking_rescheduled", moved);
  return c.json({ appointment: view(moved) });
});

appointmentRoutes.patch("/:id", requirePermission("bookings.manage"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, z.object({ complaint: z.string().max(500).nullable().optional(), referred: z.boolean().optional() }));
  const db = c.env.DB;
  const appt = await getAppointment(db, c.req.param("id"));
  await db.batch([
    db
      .prepare("UPDATE appointments SET complaint = COALESCE(?, complaint), referred = COALESCE(?, referred), updated_at = ? WHERE id = ?")
      .bind(body.complaint ?? null, body.referred === undefined ? null : body.referred ? 1 : 0, nowIso(), appt.id),
    auditStmt(db, me.id, "update", "appointment", appt.id, body),
  ]);
  return c.json({ appointment: view(await getAppointment(db, appt.id)) });
});

/** Lightweight endpoint the portal polls every few seconds for new online bookings. */
appointmentRoutes.get("/changes", requirePermission("bookings.view"), async (c) => {
  const since = c.req.query("since") ?? new Date(Date.now() - 60_000).toISOString();
  const { results } = await c.env.DB.prepare(
    `${APPOINTMENT_SELECT} WHERE a.updated_at > ? ORDER BY a.updated_at DESC LIMIT 50`,
  )
    .bind(since)
    .all<AppointmentView>();
  return c.json({ now: nowIso(), appointments: results.map(view) });
});
