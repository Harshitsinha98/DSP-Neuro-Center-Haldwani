import { GENDERS, addDays, isDate, isTime, istNow, istToUtc, normalizeIndianMobile, planDay, type Slot } from "@dsp/shared";
import { loadLabInvoice } from "../services/lab";
import { markCollectPaid } from "./collect";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { expiredLink, shareLinkExpired } from "../lib/auth";
import { timingSafeEqual } from "../lib/crypto";
import { auditStmt, getSettings, hitRateLimit, nowIso, rulesForService, type ServiceRow } from "../lib/db";
import { ApiError, clientIp, readJson } from "../lib/http";
import { createAppointment, findOrCreatePatient, getAppointment, getService, leaveClosures, loadDayPlan, tokenLabel, type AppointmentView } from "../services/booking";
import { cancelAppointmentNotifications, notifyChange, queueConfirmation, scheduleAppointmentReminders, sendNotificationNow } from "../services/notifications";
import { activeWhatsApp } from "../services/whatsapp";
import { markPaid, paidOnline, payableOnline } from "../services/payments";
import { checkoutSignatureOk, createOrder, fetchPaymentMethod, razorpayKeys, webhookSignatureOk } from "../services/razorpay";
import { newId } from "../lib/crypto";
import { rxDocument } from "./prescriptions";
import { loadDay, queueForAppointment } from "../services/queue";
import { DEPARTMENTS, type Department } from "@dsp/shared";

export const publicRoutes = new Hono<AppEnv>();

/**
 * Online bookings nobody has confirmed yet (no WhatsApp reply, payment or call
 * from reception) may hold at most this many seats of one slot, so a few fake
 * bookings can't fill the OPD. The other seats stay for confirmed patients.
 */
export const UNVERIFIED_PER_SLOT = 2;

const UNVERIFIED_SQL = "source = 'online' AND status = 'booked' AND verified_at IS NULL";

/** Unconfirmed online bookings per "date|slot" for a service and date range. */
async function unverifiedBySlot(db: D1Database, serviceId: string, from: string, to = from) {
  const { results } = await db
    .prepare(`SELECT date, slot_start, COUNT(*) AS n FROM appointments WHERE service_id = ? AND date BETWEEN ? AND ? AND ${UNVERIFIED_SQL} GROUP BY date, slot_start`)
    .bind(serviceId, from, to)
    .all<{ date: string; slot_start: string; n: number }>();
  return new Map(results.map((r) => [`${r.date}|${r.slot_start}`, r.n]));
}

/** Seats of a slot an online (unconfirmed) booking can still take. */
const onlineSeats = (available: number, unverified: number) => Math.max(0, Math.min(available, UNVERIFIED_PER_SLOT - unverified));

/** The same rules for a new booking and a reschedule: bookable online and inside the booking window. */
async function assertOnlineBookable(db: D1Database, service: ServiceRow, date: string) {
  if (!service.bookable_online) throw new ApiError(422, "This service is booked at the clinic only");
  const { slot_rules } = await getSettings(db, ["slot_rules"]);
  const rules = rulesForService(slot_rules, service);
  const today = istNow().date;
  if (date < today || date > addDays(today, rules.bookingWindowDays - 1)) throw new ApiError(422, "This date is outside the booking window");
}

/**
 * Cloudflare Turnstile (anti-bot) on the booking form, when TURNSTILE_SECRET
 * is set. Without the secret (local, tests) the check is skipped.
 */
async function assertHuman(c: { env: Env; req: { header(n: string): string | undefined } }, token: string | undefined) {
  const secret = c.env.TURNSTILE_SECRET;
  if (!secret) return;
  if (!token) throw new ApiError(403, "Please complete the check on the form and try again.", "turnstile");
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  const ip = c.req.header("CF-Connecting-IP");
  if (ip) form.append("remoteip", ip);
  let ok = false;
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    ok = ((await res.json()) as { success?: boolean }).success === true;
  } catch (err) {
    console.error(JSON.stringify({ msg: "turnstile_failed", error: String(err) }));
  }
  if (!ok) throw new ApiError(403, "Please complete the check on the form and try again.", "turnstile");
}

function publicService(s: ServiceRow, showFees: boolean) {
  return {
    id: s.id,
    slug: s.slug,
    code: s.code,
    category: s.category,
    nameEn: s.name_en,
    nameHi: s.name_hi,
    summaryEn: s.summary_en,
    summaryHi: s.summary_hi,
    prepEn: s.prep_en,
    prepHi: s.prep_hi,
    durationMin: s.duration_min,
    bookableOnline: s.bookable_online === 1,
    fee: showFees && s.show_fee === 1 && s.fee != null ? s.fee : null,
  };
}

/** Everything the website needs to render live timings, phones and services. */
publicRoutes.get("/config", async (c) => {
  const db = c.env.DB;
  const s = await getSettings(db, ["clinic", "schedule", "slot_rules", "display", "whatsapp"]);
  const { results: services } = await db.prepare("SELECT * FROM services WHERE active = 1 ORDER BY sort_order").all<ServiceRow>();
  const today = istNow().date;
  const { results: closures } = await db
    .prepare("SELECT date, reason FROM closures WHERE date >= ? AND date <= ? ORDER BY date")
    .bind(today, addDays(today, 60))
    .all();
  c.header("Cache-Control", "public, max-age=60");
  const rzKeys = await razorpayKeys(c.env);
  return c.json({
    clinic: {
      ...s.clinic,
      doctorPhone: s.clinic.showDoctorPhone ? s.clinic.doctorPhone : null,
    },
    schedule: s.schedule,
    bookingWindowDays: s.slot_rules.bookingWindowDays,
    closures,
    onlinePayment: s.display.onlinePayment && rzKeys.keySecret ? { keyId: rzKeys.keyId } : null,
    whatsappVerification: s.whatsapp.connected ? { phone: (s.whatsapp.displayPhone ?? "").replace(/\D/g, "") } : null,
    services: services.map((svc) => publicService(svc, s.display.showFees)),
  });
});

/** Next N days with a free-slot count, for the date picker. */
publicRoutes.get("/services/:service/days", async (c) => {
  const db = c.env.DB;
  const service = await getService(db, c.req.param("service"));
  if (!service.bookable_online) throw new ApiError(404, "This service is booked at the clinic only");
  const s = await getSettings(db, ["schedule", "slot_rules"]);
  const rules = rulesForService(s.slot_rules, service);
  const now = istNow();
  const from = now.date;
  const to = addDays(from, rules.bookingWindowDays - 1);
  const [{ results: counts }, { results: closures }] = await Promise.all([
    db
      .prepare(
        `SELECT date, slot_start, COUNT(*) AS n FROM appointments
         WHERE service_id = ? AND date BETWEEN ? AND ? AND status != 'cancelled' AND status != 'no_show'
         GROUP BY date, slot_start`,
      )
      .bind(service.id, from, to)
      .all<{ date: string; slot_start: string; n: number }>(),
    db.prepare("SELECT date, reason FROM closures WHERE date BETWEEN ? AND ?").bind(from, to).all<{ date: string; reason: string }>(),
  ]);
  // The doctor's leave days close their OPD for online booking.
  const leaveDays = await leaveClosures(db, service, from, to);
  const unverified = await unverifiedBySlot(db, service.id, from, to);
  const days = [];
  for (let i = 0; i < rules.bookingWindowDays; i++) {
    const date = addDays(from, i);
    const bookedBySlot: Record<string, number> = {};
    for (const r of counts) if (r.date === date) bookedBySlot[r.slot_start] = r.n;
    const plan = planDay({ date, schedule: s.schedule, rules, closures: [...closures, ...leaveDays], bookedBySlot, now });
    const free = plan.sessions
      .flatMap((x) => x.slots)
      .filter((x) => x.bookable)
      .reduce((sum, x) => sum + onlineSeats(x.available, unverified.get(`${date}|${x.start}`) ?? 0), 0);
    days.push({ date, open: plan.open, closedReason: plan.closedReason ?? null, free });
  }
  c.header("Cache-Control", "no-store");
  return c.json({ days });
});

publicRoutes.get("/services/:service/slots", async (c) => {
  const db = c.env.DB;
  const date = c.req.query("date") ?? "";
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const service = await getService(db, c.req.param("service"));
  if (!service.bookable_online) throw new ApiError(404, "This service is booked at the clinic only");
  const { plan } = await loadDayPlan(db, service, date);
  const unverified = await unverifiedBySlot(db, service.id, date);
  const view = (slot: Slot) => ({ start: slot.start, end: slot.end, available: slot.bookable ? onlineSeats(slot.available, unverified.get(`${date}|${slot.start}`) ?? 0) : 0 });
  c.header("Cache-Control", "no-store");
  return c.json({
    date,
    open: plan.open,
    closedReason: plan.closedReason ?? null,
    sessions: plan.sessions.map((s) => ({ id: s.session.id, labelEn: s.session.labelEn, labelHi: s.session.labelHi, start: s.session.start, end: s.session.end, slots: s.slots.map(view) })),
  });
});

const bookingSchema = z.object({
  service: z.string().min(1).max(60),
  date: z.string().refine(isDate, "Invalid date"),
  slot: z.string().refine(isTime, "Invalid time"),
  name: z.string().trim().min(2).max(80),
  phone: z.string().min(10).max(16),
  age: z.coerce.number().int().min(0).max(120).optional().nullable(),
  gender: z.enum(GENDERS).optional().nullable(),
  complaint: z.string().trim().max(500).optional().nullable(),
  referred: z.boolean().optional(),
  consent: z.literal(true, { message: "Please accept the consent to continue" }),
  // WhatsApp updates are a separate tick on the form. Left out = no.
  whatsappOptIn: z.boolean().default(false),
  // Cloudflare Turnstile token (required only when the server has TURNSTILE_SECRET).
  turnstileToken: z.string().max(2048).optional(),
  // Honeypot field: real browsers leave it empty.
  website: z.string().max(0).optional(),
});

function verificationLink(phone: string, code: string) {
  const text = `नमस्ते, मेरी बुकिंग कन्फर्म करें। कोड: ${code}`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

async function payInfo(env: AppEnv["Bindings"], a: AppointmentView) {
  const paid = await paidOnline(env.DB, a.id);
  const due = paid ? null : await payableOnline(env, a);
  return { paid, due };
}

function bookingView(a: AppointmentView, pay?: { paid: number; due: number | null; refundDue?: number }) {
  return {
    payment: pay ?? null,
    code: a.code,
    status: a.status,
    verified: Boolean(a.verified_at),
    serviceId: a.service_id,
    serviceNameEn: a.service_name_en,
    serviceNameHi: a.service_name_hi,
    prepEn: a.service_prep_en,
    prepHi: a.service_prep_hi,
    date: a.date,
    slotStart: a.slot_start,
    slotEnd: a.slot_end,
    token: tokenLabel(a),
    patientName: a.patient_name,
    phoneLast4: a.patient_phone.slice(-4),
  };
}

publicRoutes.post("/bookings", async (c) => {
  const db = c.env.DB;
  const ip = clientIp(c);
  if (!(await hitRateLimit(db, `book:ip:${ip}`, 8, 60))) throw new ApiError(429, "Too many bookings from this network. Please call the clinic.");
  const body = await readJson(c, bookingSchema);
  await assertHuman(c, body.turnstileToken);
  const phone = normalizeIndianMobile(body.phone);
  if (!phone) throw new ApiError(422, "phone: Enter a valid 10 digit mobile number");
  if (!(await hitRateLimit(db, `book:phone:${phone}`, 4, 24 * 60))) throw new ApiError(429, "This number already has several bookings today. Please call the clinic.");

  const service = await getService(db, body.service);
  await assertOnlineBookable(db, service, body.date);

  // The booking ID is not repeated here: knowing a name and number must not be enough to get it.
  const duplicate = await db
    .prepare(
      `SELECT a.code FROM appointments a JOIN patients p ON p.id = a.patient_id
       WHERE p.phone = ? AND lower(trim(p.name)) = lower(trim(?)) AND a.service_id = ? AND a.date = ? AND a.status IN ('booked','confirmed')`,
    )
    .bind(phone, body.name, service.id, body.date)
    .first<{ code: string }>();
  if (duplicate) throw new ApiError(409, "You already have a booking on this day. Open My bookings or call the clinic.", "duplicate");
  // One unconfirmed online booking per number per day; confirm it (or call) before booking another.
  const pending = await db
    .prepare("SELECT 1 FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE p.phone = ? AND a.date = ? AND a.source = 'online' AND a.status = 'booked' AND a.verified_at IS NULL LIMIT 1")
    .bind(phone, body.date)
    .first();
  if (pending) throw new ApiError(409, "This number already has a booking on this day waiting for confirmation. Confirm it first, or call the clinic to book more.", "unverified_pending");
  const held = (await unverifiedBySlot(db, service.id, body.date)).get(`${body.date}|${body.slot}`) ?? 0;
  if (held >= UNVERIFIED_PER_SLOT) throw new ApiError(409, "This slot just filled up, please pick another time", "slot_full");

  const patient = await findOrCreatePatient(db, { name: body.name, phone, age: body.age, gender: body.gender }, null);
  const appt = await createAppointment(db, {
    service,
    date: body.date,
    slotStart: body.slot,
    patientId: patient.id,
    source: "online",
    complaint: body.complaint,
    referred: body.referred,
    createdBy: null,
    verified: false,
  });
  // Two bookings at the same moment can both pass the count above: the later one gives its seat back.
  const { results: first } = await db
    .prepare(`SELECT id FROM appointments WHERE service_id = ? AND date = ? AND slot_start = ? AND ${UNVERIFIED_SQL} ORDER BY created_at, id LIMIT ?`)
    .bind(service.id, appt.date, appt.slot_start, UNVERIFIED_PER_SLOT)
    .all<{ id: string }>();
  if (!first.some((r) => r.id === appt.id)) {
    await db.batch([db.prepare("DELETE FROM notifications WHERE appointment_id = ?").bind(appt.id), db.prepare("DELETE FROM appointments WHERE id = ?").bind(appt.id)]);
    throw new ApiError(409, "This slot just filled up, please pick another time", "slot_full");
  }
  await auditStmt(db, null, "create", "appointment", appt.id, { source: "online", ip, whatsappOptIn: body.whatsappOptIn }).run();

  if (body.whatsappOptIn) {
    await db.prepare("UPDATE patients SET whatsapp_opt_in = 1, whatsapp_opt_in_at = COALESCE(whatsapp_opt_in_at, ?) WHERE id = ?").bind(nowIso(), patient.id).run();
  }
  const wa = await activeWhatsApp(c.env).catch(() => null);
  let autoConfirm = false;
  if (wa && body.whatsappOptIn) {
    // Only with the patient's WhatsApp consent: send the confirmation straight away.
    // The booking turns "confirmed" when Meta reports the message as delivered (see webhook).
    // Without consent the patient confirms by messaging the code (verify link), paying online, or reception calls.
    const nid = await queueConfirmation(db, appt);
    if (nid) {
      autoConfirm = true;
      c.executionCtx.waitUntil(sendNotificationNow(c.env, nid).catch((err) => console.error(JSON.stringify({ msg: "confirm_send_failed", error: String(err) }))));
    }
  }
  return c.json(
    {
      booking: bookingView(appt, await payInfo(c.env, appt)),
      manageUrl: `${c.env.PUBLIC_SITE_URL}/booking?code=${appt.code}&t=${appt.manage_token}`,
      verify: wa ? { whatsappUrl: verificationLink(wa.displayPhone.replace(/\D/g, ""), appt.code) } : null,
      autoConfirm,
    },
    201,
  );
});

async function loadManaged(c: { env: AppEnv["Bindings"] }, code: string, token: string) {
  const row = await c.env.DB.prepare("SELECT id, manage_token FROM appointments WHERE code = ?").bind(code.toUpperCase()).first<{ id: string; manage_token: string }>();
  const enc = new TextEncoder();
  if (!row || !timingSafeEqual(enc.encode(row.manage_token), enc.encode(token))) throw new ApiError(404, "Booking not found");
  return getAppointment(c.env.DB, row.id);
}

publicRoutes.get("/bookings/:code", async (c) => {
  const appt = await loadManaged(c, c.req.param("code"), c.req.query("t") ?? "");
  const wa = appt.verified_at ? null : await activeWhatsApp(c.env).catch(() => null);
  c.header("Cache-Control", "no-store");
  return c.json({ booking: bookingView(appt, await payInfo(c.env, appt)), verify: wa ? { whatsappUrl: verificationLink(wa.displayPhone.replace(/\D/g, ""), appt.code) } : null });
});

publicRoutes.post("/bookings/:code/cancel", async (c) => {
  const body = await readJson(c, z.object({ t: z.string().min(10) }));
  const appt = await loadManaged(c, c.req.param("code"), body.t);
  if (!["booked", "confirmed"].includes(appt.status)) throw new ApiError(409, "This booking can no longer be cancelled online");
  const ts = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE appointments SET status = 'cancelled', cancelled_reason = 'patient', status_changed_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, appt.id),
    auditStmt(c.env.DB, null, "cancel", "appointment", appt.id, { by: "patient" }),
  ]);
  await cancelAppointmentNotifications(c.env.DB, appt.id);
  await c.env.DB.prepare("UPDATE payments SET status = 'refund_due', updated_at = ? WHERE appointment_id = ? AND status = 'paid'").bind(ts, appt.id).run();
  await notifyChange(c.env, c.executionCtx, "booking_cancelled", appt);
  const refund = await c.env.DB.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE appointment_id = ? AND status = 'refund_due'").bind(appt.id).first<{ n: number }>();
  return c.json({ booking: bookingView(await getAppointment(c.env.DB, appt.id), { paid: 0, due: null, refundDue: refund?.n ?? 0 }) });
});

publicRoutes.post("/bookings/:code/reschedule", async (c) => {
  const body = await readJson(c, z.object({ t: z.string().min(10), date: z.string().refine(isDate), slot: z.string().refine(isTime) }));
  const db = c.env.DB;
  const appt = await loadManaged(c, c.req.param("code"), body.t);
  if (!["booked", "confirmed"].includes(appt.status)) throw new ApiError(409, "This booking can no longer be changed online");
  const service = await getService(db, appt.service_id);
  // Same rules as a new online booking: bookable online, booking window, closures and the doctor's leave
  // (createAppointment without staff options closes leave days), and the unconfirmed-seat limit.
  await assertOnlineBookable(db, service, body.date);
  if (!appt.verified_at) {
    const held = (await unverifiedBySlot(db, service.id, body.date)).get(`${body.date}|${body.slot}`) ?? 0;
    const self = appt.date === body.date && appt.slot_start === body.slot ? 1 : 0;
    if (held - self >= UNVERIFIED_PER_SLOT) throw new ApiError(409, "This slot just filled up, please pick another time", "slot_full");
  }
  // Book the new slot first so the patient never ends up with nothing.
  const fresh = await createAppointment(db, {
    service,
    date: body.date,
    slotStart: body.slot,
    patientId: appt.patient_id,
    source: "online",
    complaint: appt.complaint,
    referred: appt.referred === 1,
    createdBy: null,
    verified: Boolean(appt.verified_at),
  });
  const ts = nowIso();
  // Keep the patient's code and link: move the new slot onto the old row.
  await db.batch([
    db.prepare("UPDATE appointments SET status = 'cancelled', cancelled_reason = 'rescheduled', updated_at = ? WHERE id = ?").bind(ts, fresh.id),
    db
      .prepare("UPDATE appointments SET date = ?, slot_start = ?, slot_end = ?, token_no = ?, updated_at = ? WHERE id = ?")
      .bind(fresh.date, fresh.slot_start, fresh.slot_end, fresh.token_no, ts, appt.id),
    db.prepare("DELETE FROM notifications WHERE appointment_id = ?").bind(fresh.id),
    db.prepare("DELETE FROM appointments WHERE id = ?").bind(fresh.id),
    auditStmt(db, null, "reschedule", "appointment", appt.id, { from: `${appt.date} ${appt.slot_start}`, to: `${fresh.date} ${fresh.slot_start}` }),
  ]);
  const moved = await getAppointment(db, appt.id);
  await scheduleAppointmentReminders(db, moved);
  await notifyChange(c.env, c.executionCtx, "booking_rescheduled", moved);
  return c.json({ booking: bookingView(moved, await payInfo(c.env, moved)) });
});

/** Live position in today's queue for the patient's own booking. */
publicRoutes.get("/bookings/:code/queue", async (c) => {
  const appt = await loadManaged(c, c.req.param("code"), c.req.query("t") ?? "");
  c.header("Cache-Control", "no-store");
  return c.json({ queue: await queueForAppointment(c.env.DB, appt.id) });
});

/**
 * Waiting-room TV. Shows token numbers only (no names). Protected by a key
 * the admin copies from Settings, so the screen needs no staff login.
 */
publicRoutes.get("/tv", async (c) => {
  const db = c.env.DB;
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'tv'").first<{ value: string }>();
  const key = row ? (JSON.parse(row.value).key as string) : "";
  const given = c.req.query("k") ?? "";
  const enc = new TextEncoder();
  if (!key || !timingSafeEqual(enc.encode(given), enc.encode(key))) throw new ApiError(403, "This display link is not valid. Copy a new one from Settings.");
  const today = istNow().date;
  const rows = await loadDay(db, today);
  const label = (r: { service_code: string; token_no: number }) => tokenLabel(r);
  const withDoctor = rows.filter((r) => r.stage === "with_doctor" || (!r.stage && r.status === "in_consultation"));
  const ready = rows.filter((r) => r.stage === "review" || r.stage === "ready");
  const preparing = rows.filter((r) => ["arrived", "vitals", "vitals_done"].includes(r.stage ?? "") || (!r.stage && r.status === "arrived"));
  const { results: depts } = await db
    .prepare(
      `SELECT t.department, s.code AS service_code, a.token_no FROM tasks t JOIN appointments a ON a.id = t.appointment_id JOIN services s ON s.id = a.service_id
       WHERE a.date = ? AND t.status = 'in_progress' AND t.kind = 'test' ORDER BY t.started_at`,
    )
    .bind(today)
    .all<{ department: Department; service_code: string; token_no: number }>();
  const byDept: Record<string, string[]> = {};
  for (const d of depts) (byDept[d.department] ??= []).push(label(d));
  const { clinic } = await getSettings(db, ["clinic"]);
  c.header("Cache-Control", "no-store");
  return c.json({
    clinic: { nameEn: clinic.nameEn, nameHi: clinic.nameHi },
    now: withDoctor.map((r) => ({ token: label(r), since: r.sent_to_doctor_at })),
    next: [...ready, ...preparing].slice(0, 8).map((r) => ({ token: label(r), ready: r.stage === "ready" || r.stage === "review" })),
    waiting: ready.length + preparing.length,
    departments: Object.entries(byDept).map(([d, tokens]) => ({ en: DEPARTMENTS[d as Department]?.en ?? d, hi: DEPARTMENTS[d as Department]?.hi ?? d, tokens })),
  });
});

// ─── Online OPD fee (Razorpay) ─────────────────────────────────────────────

publicRoutes.post("/bookings/:code/pay", async (c) => {
  const body = await readJson(c, z.object({ t: z.string().min(10) }));
  const db = c.env.DB;
  if (!(await hitRateLimit(db, `pay:ip:${clientIp(c)}`, 20, 60))) throw new ApiError(429, "Too many tries. Please wait.");
  const appt = await loadManaged(c, c.req.param("code"), body.t);
  if (await paidOnline(db, appt.id)) throw new ApiError(409, "Already paid");
  const amount = await payableOnline(c.env, appt);
  if (!amount) throw new ApiError(409, "Online payment is not available for this booking");
  const order = await createOrder(c.env, amount, appt.code, { appointment_id: appt.id, token: tokenLabel(appt) });
  const ts = nowIso();
  await db
    .prepare("INSERT INTO payments (id, appointment_id, patient_id, order_id, amount, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'created', ?, ?)")
    .bind(newId("pay"), appt.id, appt.patient_id, order.id, amount, ts, ts)
    .run();
  return c.json({
    keyId: (await razorpayKeys(c.env)).keyId,
    orderId: order.id,
    amount: amount * 100,
    description: `${appt.service_name_en} · ${tokenLabel(appt)}`,
    prefill: { name: appt.patient_name, contact: `+${appt.patient_phone}` },
  });
});

publicRoutes.post("/bookings/:code/pay/verify", async (c) => {
  const body = await readJson(c, z.object({ t: z.string().min(10), orderId: z.string().min(5), paymentId: z.string().min(5), signature: z.string().min(10) }));
  const appt = await loadManaged(c, c.req.param("code"), body.t);
  const row = await c.env.DB.prepare("SELECT appointment_id FROM payments WHERE order_id = ?").bind(body.orderId).first<{ appointment_id: string }>();
  if (!row || row.appointment_id !== appt.id) throw new ApiError(404, "Payment not found");
  if (!(await checkoutSignatureOk(c.env, body.orderId, body.paymentId, body.signature))) throw new ApiError(400, "Payment could not be verified");
  await markPaid(c.env.DB, body.orderId, body.paymentId, await fetchPaymentMethod(c.env, body.paymentId));
  await auditStmt(c.env.DB, null, "paid_online", "appointment", appt.id, { orderId: body.orderId, paymentId: body.paymentId }).run();
  const fresh = await getAppointment(c.env.DB, appt.id);
  return c.json({ booking: bookingView(fresh, await payInfo(c.env, fresh)) });
});

/** Razorpay → us. Confirms payments even if the patient closed the page before the callback. */
export const razorpayWebhook = new Hono<AppEnv>();
razorpayWebhook.post("/", async (c) => {
  const raw = await c.req.arrayBuffer();
  if (!(await webhookSignatureOk(c.env, raw, c.req.header("X-Razorpay-Signature") ?? ""))) return c.text("Bad signature", 401);
  const evt = JSON.parse(new TextDecoder().decode(raw)) as any;
  const p = evt?.payload?.payment?.entity;
  const qr = evt?.payload?.qr_code?.entity;
  if (evt.event === "qr_code.credited" && qr?.id) {
    // Counter QR (reception / pharmacy) paid.
    await markCollectPaid(c.env.DB, String(qr.id), p?.id ? String(p.id) : null);
  } else if (p?.order_id && (evt.event === "payment.captured" || evt.event === "order.paid")) {
    await markPaid(c.env.DB, String(p.order_id), String(p.id), p.method ?? null);
  } else if (p?.order_id && evt.event === "payment.failed") {
    await c.env.DB.prepare("UPDATE payments SET status = 'failed', updated_at = ? WHERE order_id = ? AND status = 'created'").bind(nowIso(), String(p.order_id)).run();
  }
  return c.text("ok");
});

/** Patient's own copy of a signed prescription (link sent on WhatsApp). */
publicRoutes.get("/prescriptions/:id", async (c) => {
  const db = c.env.DB;
  const rx = await db.prepare("SELECT * FROM prescriptions WHERE id = ?").bind(c.req.param("id")).first<any>();
  const enc = new TextEncoder();
  const t = c.req.query("t") ?? "";
  if (!rx || rx.status !== "final" || !timingSafeEqual(enc.encode(rx.share_token), enc.encode(t))) throw new ApiError(404, "Prescription not found");
  const appt = await getAppointment(db, rx.appointment_id);
  if (await shareLinkExpired(c, [rx.signed_at, rx.shared_at], appt.patient_phone)) return expiredLink(c);
  const strip = (d: Awaited<ReturnType<typeof rxDocument>>) => ({ ...d, patient: { ...d.patient, phone: undefined } });
  const doc = await rxDocument(db, rx, appt, c.env.PUBLIC_SITE_URL);
  // Every doctor the patient saw that day: the same link shows all of the visit's prescriptions.
  const { results: siblings } = await db.prepare("SELECT * FROM prescriptions WHERE appointment_id = ? AND id != ? AND status = 'final' ORDER BY signed_at").bind(rx.appointment_id, rx.id).all<any>();
  const others = await Promise.all(siblings.map(async (r) => strip(await rxDocument(db, r, appt, c.env.PUBLIC_SITE_URL))));
  c.header("Cache-Control", "no-store");
  return c.json({ rx: strip(doc), others });
});

/** Patient's copy of the Lotus Diagnostic invoice (link sent on WhatsApp). */
publicRoutes.get("/lab-bills/:id", async (c) => {
  const r = await loadLabInvoice(c.env.DB, c.req.param("id"));
  const enc = new TextEncoder();
  if (!r || !timingSafeEqual(enc.encode(r.invoice.share_token), enc.encode(c.req.query("t") ?? ""))) throw new ApiError(404, "Bill not found");
  if (await shareLinkExpired(c, [r.invoice.created_at, r.invoice.shared_at], r.invoice.patient_phone)) return expiredLink(c);
  const { share_token: _t, patient_phone: _p, created_by: _c, shared_at: _s, ...invoice } = r.invoice;
  c.header("Cache-Control", "no-store");
  return c.json({ ...r, invoice });
});

// ─── Online bookings never confirmed (cron) ───────────────────────────────

/**
 * Unconfirmed online bookings are cancelled 4 hours after booking, or 2 hours before the slot if that comes first.
 * Only bookings that could be confirmed on WhatsApp (patient ticked WhatsApp consent): without it the website told
 * the patient the booking stands, so those stay in reception's "unconfirmed" list for a phone call instead.
 */
const SWEEP_SQL = `${UNVERIFIED_SQL} AND patient_id IN (SELECT id FROM patients WHERE whatsapp_opt_in = 1)`;
const CONFIRM_WITHIN_MS = 4 * 3600_000;
const CONFIRM_BEFORE_SLOT_MS = 2 * 3600_000;
/** A booking made close to its slot still gets this long to be confirmed. */
const CONFIRM_GRACE_MS = 30 * 60_000;

/**
 * Cancels online bookings nobody confirmed in time (no WhatsApp, payment or
 * call from reception), so the seat goes back on sale. The patient gets no
 * WhatsApp about it (they never confirmed the number). Called from the cron.
 */
export async function sweepUnconfirmedBookings(env: Env) {
  const db = env.DB;
  const { results } = await db
    .prepare(`SELECT id, date, slot_start, created_at FROM appointments WHERE ${SWEEP_SQL}`)
    .all<{ id: string; date: string; slot_start: string; created_at: string }>();
  const now = Date.now();
  let cancelled = 0;
  for (const a of results) {
    const made = new Date(a.created_at).getTime();
    const deadline = Math.max(Math.min(made + CONFIRM_WITHIN_MS, istToUtc(a.date, a.slot_start).getTime() - CONFIRM_BEFORE_SLOT_MS), made + CONFIRM_GRACE_MS);
    if (now < deadline) continue;
    const ts = nowIso();
    const res = await db
      .prepare(`UPDATE appointments SET status = 'cancelled', cancelled_reason = 'Not confirmed', status_changed_at = ?, updated_at = ? WHERE id = ? AND ${SWEEP_SQL}`)
      .bind(ts, ts, a.id)
      .run();
    if (!res.meta.changes) continue;
    cancelled++;
    await auditStmt(db, null, "auto_cancel", "appointment", a.id, { reason: "Not confirmed" }).run();
    await cancelAppointmentNotifications(db, a.id);
  }
  return { checked: results.length, cancelled };
}
