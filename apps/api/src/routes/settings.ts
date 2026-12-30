import { SERVICE_CATEGORIES, isDate, isTime, istNow, normalizeIndianMobile, validateSchedule, validateSlotRules } from "@dsp/shared";
import { keyMode, razorpayKeys, razorpayReady, removeRazorpayKeys, saveRazorpayKeys, testRazorpayKeys } from "../services/razorpay";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../lib/auth";
import { newId, randomToken } from "../lib/crypto";
import { auditStmt, getBillingRules, getSettings, nowIso, putSettingStmt } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { cancelBookings } from "../services/booking";

export const settingsRoutes = new Hono<AppEnv>();

// ─── Online payment keys (Razorpay). Admin only: these move money. ─────────

function adminOnly(c: { get(k: "user"): { role: string } }) {
  if (c.get("user").role !== "admin") throw new ApiError(403, "Only the admin can change payment keys");
}

settingsRoutes.get("/razorpay", requirePermission("settings.manage"), async (c) => {
  adminOnly(c);
  const k = await razorpayKeys(c.env);
  const row = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'razorpay'").first<{ value: string }>();
  const saved = row ? (JSON.parse(row.value) as { updatedAt?: string }) : null;
  return c.json({
    keyId: k.keyId,
    mode: k.keyId ? keyMode(k.keyId) : null,
    hasSecret: Boolean(k.keySecret),
    hasWebhookSecret: Boolean(k.webhookSecret),
    source: k.source,
    updatedAt: saved?.updatedAt ?? null,
    webhookUrl: `${c.env.PUBLIC_SITE_URL}/api/razorpay/webhook`,
  });
});

settingsRoutes.put("/razorpay", requirePermission("settings.manage"), async (c) => {
  adminOnly(c);
  const body = await readJson(
    c,
    z.object({
      keyId: z.string().trim().regex(/^rzp_(test|live)_[A-Za-z0-9]{8,32}$/, "Key ID starts with rzp_test_ or rzp_live_"),
      keySecret: z.string().trim().max(80).optional(),
      webhookSecret: z.string().trim().max(120).optional(),
    }),
  );
  // Check the pair with Razorpay before saving, when a new secret is given.
  if (body.keySecret) {
    const t = await testRazorpayKeys(c.env, { keyId: body.keyId, keySecret: body.keySecret });
    if (!t.ok) throw new ApiError(422, `Razorpay did not accept these keys: ${t.message}`);
  }
  try {
    await saveRazorpayKeys(c.env, body, c.get("user").id);
  } catch (err) {
    throw new ApiError(422, err instanceof Error ? err.message : String(err));
  }
  await auditStmt(c.env.DB, c.get("user").id, "update", "setting", "razorpay", { keyId: body.keyId, mode: keyMode(body.keyId), secret: Boolean(body.keySecret), webhook: Boolean(body.webhookSecret) }).run();
  return c.json({ ok: true, mode: keyMode(body.keyId) });
});

settingsRoutes.post("/razorpay/test", requirePermission("settings.manage"), async (c) => {
  adminOnly(c);
  return c.json(await testRazorpayKeys(c.env));
});

settingsRoutes.delete("/razorpay", requirePermission("settings.manage"), async (c) => {
  adminOnly(c);
  await removeRazorpayKeys(c.env);
  await auditStmt(c.env.DB, c.get("user").id, "delete", "setting", "razorpay").run();
  return c.json({ ok: true });
});

settingsRoutes.get("/", requirePermission("bookings.view"), async (c) => {
  const s = await getSettings(c.env.DB, ["clinic", "schedule", "slot_rules", "display", "reminders", "whatsapp"]);
  const pad = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'rx_pad'").first<{ value: string }>();
  const { results: services } = await c.env.DB.prepare("SELECT * FROM services ORDER BY sort_order").all();
  const { results: closures } = await c.env.DB.prepare("SELECT date, reason FROM closures WHERE date >= ? ORDER BY date").bind(istNow().date).all();
  const { tokenEncrypted: _secret, ...whatsapp } = s.whatsapp;
  const extra = await c.env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('lotus', 'payments')").all<{ key: string; value: string }>();
  const ext = Object.fromEntries(extra.results.map((r) => [r.key, JSON.parse(r.value)]));
  return c.json({ ...s, whatsapp, services, closures, rx_pad: pad ? JSON.parse(pad.value) : null, razorpayReady: await razorpayReady(c.env), lotus: ext.lotus ?? null, payments: ext.payments ?? { upiId: "", upiName: "DSP Neuro Center", razorpayQr: false }, billing: await getBillingRules(c.env.DB), siteUrl: c.env.PUBLIC_SITE_URL });
});

const sessionSchema = z.object({
  id: z.string().min(1).max(30),
  labelEn: z.string().min(1).max(30),
  labelHi: z.string().min(1).max(30),
  start: z.string().refine(isTime),
  end: z.string().refine(isTime),
});

const UPI_RE = /^$|^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;
/**
 * Settings that move money or speak for the clinic: only the admin (role), not anyone
 * with settings.manage. Razorpay keys (above) and WhatsApp (routes/whatsapp.ts,
 * settings.whatsapp, which only the admin can hold) are admin-only as well.
 */
const ADMIN_ONLY_KEYS = new Set(["payments", "billing", "razorpay", "whatsapp"]);

const settingSchemas = {
  clinic: z.object({
    nameEn: z.string().min(2).max(80),
    nameHi: z.string().min(2).max(80),
    addressEn: z.string().min(5).max(300),
    addressHi: z.string().min(5).max(300),
    appointmentPhone: z.string(),
    doctorPhone: z.string(),
    showDoctorPhone: z.boolean(),
    whatsappPhone: z.string(),
    mapsUrl: z.string().url().max(300),
    googleRating: z.number().min(0).max(5).nullable(),
    googleReviewCount: z.number().int().min(0).nullable(),
  }),
  schedule: z.array(z.array(sessionSchema).max(4)).length(7),
  slot_rules: z.object({
    slotMinutes: z.number().int(),
    patientsPerSlot: z.number().int(),
    bookingWindowDays: z.number().int(),
    minLeadMinutes: z.number().int(),
  }),
  rx_pad: z.object({
    doctorNameEn: z.string().max(80),
    doctorNameHi: z.string().max(80),
    degreesEn: z.string().max(120),
    degreesHi: z.string().max(120),
    titleEn: z.string().max(120),
    titleHi: z.string().max(120),
    regNo: z.string().max(60),
    linesEn: z.array(z.string().max(120)).max(4),
    linesHi: z.array(z.string().max(120)).max(4),
    timingEn: z.string().max(120),
    closedHi: z.string().max(60),
    footerNote: z.string().max(80),
    bookingQr: z.boolean().default(true),
  }),
  display: z.object({ showFees: z.boolean(), onlinePayment: z.boolean().default(false) }),
  lotus: z.object({
    name: z.string().trim().min(2).max(80),
    tagline: z.string().trim().max(80).default(""),
    address: z.string().trim().max(300),
    phone: z.string().trim().max(20),
    phone2: z.string().trim().max(20).default(""),
    gstin: z.string().trim().toUpperCase().regex(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "GSTIN is 15 characters, e.g. 05ABCDE1234F1Z5"),
    stateCode: z.string().trim().max(2),
    stateName: z.string().trim().max(40),
    terms: z.string().trim().max(400),
  }),
  payments: z.object({
    upiId: z.string().trim().regex(UPI_RE, "UPI ID looks like clinicname@okhdfcbank"),
    upiName: z.string().trim().min(2).max(50),
    razorpayQr: z.boolean().default(false),
    // Lotus Diagnostic and Daksh Medical Store have their own bank accounts (separate GSTINs).
    // Empty = counter QR pays the clinic's UPI ID.
    lotusUpiId: z.string().trim().regex(UPI_RE, "Lotus UPI ID looks like name@bank").default(""),
    lotusUpiName: z.string().trim().max(50).default(""),
    dakshUpiId: z.string().trim().regex(UPI_RE, "Daksh UPI ID looks like name@bank").default(""),
    dakshUpiName: z.string().trim().max(50).default(""),
  }),
  billing: z.object({
    discountCapPct: z.number().int().min(0).max(100),
    pharmacyDiscountCapPct: z.number().int().min(0).max(100),
    requireUtr: z.boolean(),
    returnDays: z.number().int().min(0).max(90),
  }),
  reminders: z.object({
    dayBeforeEnabled: z.boolean(),
    dayBeforeAt: z.string().refine(isTime),
    sameDayEnabled: z.boolean(),
    sameDayHoursBefore: z.number().int().min(1).max(6),
    followupEnabled: z.boolean(),
    followupDaysBefore: z.number().int().min(0).max(7),
    followupMissedEnabled: z.boolean(),
    followupMissedAfterDays: z.number().int().min(1).max(30),
    validityDays: z.number().int().min(0).max(60),
    validityReminderEnabled: z.boolean(),
    turnSoonEnabled: z.boolean().default(true),
    turnSoonAhead: z.number().int().min(1).max(10).default(3),
  }),
} as const;

type EditableKey = keyof typeof settingSchemas;

settingsRoutes.put("/:key", requirePermission("settings.manage"), async (c) => {
  const key = c.req.param("key") as EditableKey;
  const schema = settingSchemas[key];
  if (!schema) throw new ApiError(404, "Unknown setting");
  if (ADMIN_ONLY_KEYS.has(key) && c.get("user").role !== "admin") throw new ApiError(403, "Only the admin can change payment and billing settings");
  const value: any = await readJson(c, schema);
  if (key === "schedule") {
    const err = validateSchedule(value);
    if (err) throw new ApiError(422, err);
  }
  if (key === "slot_rules") {
    const err = validateSlotRules(value);
    if (err) throw new ApiError(422, err);
  }
  if (key === "clinic") {
    for (const f of ["appointmentPhone", "doctorPhone", "whatsappPhone"] as const) {
      const n = normalizeIndianMobile(value[f]);
      if (!n) throw new ApiError(422, `${f}: Enter a valid mobile number`);
      value[f] = n;
    }
  }
  const me = c.get("user");
  await c.env.DB.batch([putSettingStmt(c.env.DB, key, value, me.id), auditStmt(c.env.DB, me.id, "update", "setting", key, value)]);
  return c.json({ ok: true, value });
});

// ─── Services ──────────────────────────────────────────────────────────────

const serviceSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/, "Use lowercase letters, numbers and dashes"),
  code: z.string().regex(/^[A-Z]{2,4}$/, "Use 2–4 capital letters"),
  category: z.enum(SERVICE_CATEGORIES),
  nameEn: z.string().trim().min(2).max(80),
  nameHi: z.string().trim().min(2).max(80),
  summaryEn: z.string().max(400).default(""),
  summaryHi: z.string().max(400).default(""),
  prepEn: z.string().max(600).default(""),
  prepHi: z.string().max(600).default(""),
  durationMin: z.number().int().min(5).max(480),
  fee: z.number().int().min(0).max(1_000_000).nullable(),
  showFee: z.boolean(),
  bookableOnline: z.boolean(),
  slotMinutes: z.number().int().min(5).max(120).nullable(),
  patientsPerSlot: z.number().int().min(1).max(50).nullable(),
  active: z.boolean(),
  sortOrder: z.number().int().min(0).max(1000),
  doctorId: z.string().max(40).nullable().default(null), // NULL = the clinic's primary doctor
});

function serviceValues(b: z.infer<typeof serviceSchema>) {
  return [b.slug, b.code, b.category, b.nameEn, b.nameHi, b.summaryEn, b.summaryHi, b.prepEn, b.prepHi, b.durationMin, b.fee, b.showFee ? 1 : 0, b.bookableOnline ? 1 : 0, b.slotMinutes, b.patientsPerSlot, b.active ? 1 : 0, b.sortOrder, b.doctorId, nowIso()];
}

settingsRoutes.post("/services", requirePermission("settings.manage"), async (c) => {
  const body = await readJson(c, serviceSchema);
  const id = newId("svc");
  const me = c.get("user");
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO services (slug, code, category, name_en, name_hi, summary_en, summary_hi, prep_en, prep_hi, duration_min, fee, show_fee, bookable_online, slot_minutes, patients_per_slot, active, sort_order, doctor_id, updated_at, id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(...serviceValues(body), id),
      auditStmt(c.env.DB, me.id, "create", "service", id, body),
    ]);
  } catch (err) {
    if (err instanceof Error && /UNIQUE/.test(err.message)) throw new ApiError(409, "A service with this URL name already exists");
    throw err;
  }
  return c.json({ id }, 201);
});

settingsRoutes.put("/services/:id", requirePermission("settings.manage"), async (c) => {
  const body = await readJson(c, serviceSchema);
  const me = c.get("user");
  // Fee changes move money: keep the old and new fee as their own audit row.
  const before = await c.env.DB.prepare("SELECT fee, show_fee FROM services WHERE id = ?").bind(c.req.param("id")).first<{ fee: number | null; show_fee: number }>();
  const feeChanged = before && before.fee !== body.fee;
  const res = await c.env.DB.batch([
    ...(feeChanged ? [auditStmt(c.env.DB, me.id, "fee_change", "service", c.req.param("id"), { from: before.fee, to: body.fee, service: body.nameEn })] : []),
    c.env.DB.prepare(
      `UPDATE services SET slug = ?, code = ?, category = ?, name_en = ?, name_hi = ?, summary_en = ?, summary_hi = ?, prep_en = ?, prep_hi = ?,
         duration_min = ?, fee = ?, show_fee = ?, bookable_online = ?, slot_minutes = ?, patients_per_slot = ?, active = ?, sort_order = ?, doctor_id = ?, updated_at = ?
       WHERE id = ?`,
    ).bind(...serviceValues(body), c.req.param("id")),
    auditStmt(c.env.DB, me.id, "update", "service", c.req.param("id"), body),
  ]);
  if (!res[feeChanged ? 1 : 0]!.meta.changes) throw new ApiError(404, "Service not found");
  return c.json({ ok: true });
});

// ─── Holidays / closures ───────────────────────────────────────────────────

settingsRoutes.post("/closures", requirePermission("settings.manage"), async (c) => {
  const body = await readJson(c, z.object({ date: z.string().refine(isDate), reason: z.string().trim().min(2).max(80) }));
  const me = c.get("user");
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO closures (date, reason, created_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(date) DO UPDATE SET reason = excluded.reason")
      .bind(body.date, body.reason, me.id, nowIso()),
    auditStmt(c.env.DB, me.id, "create", "closure", body.date, body),
  ]);
  const affected = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM appointments WHERE date = ? AND status IN ('booked','confirmed')").bind(body.date).first<{ n: number }>();
  return c.json({ ok: true, affectedBookings: affected?.n ?? 0 });
});

settingsRoutes.delete("/closures/:date", requirePermission("settings.manage"), async (c) => {
  const me = c.get("user");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM closures WHERE date = ?").bind(c.req.param("date")),
    auditStmt(c.env.DB, me.id, "delete", "closure", c.req.param("date")),
  ]);
  return c.json({ ok: true });
});

/** Cancel every upcoming booking on a closed day and send each patient the cancellation WhatsApp. */
settingsRoutes.post("/closures/:date/cancel-bookings", requirePermission("settings.manage"), async (c) => {
  const date = c.req.param("date");
  const db = c.env.DB;
  if (!(await db.prepare("SELECT 1 FROM closures WHERE date = ?").bind(date).first())) throw new ApiError(404, "This day is not marked closed");
  const { results } = await db.prepare("SELECT id FROM appointments WHERE date = ? AND status IN ('booked','confirmed') ORDER BY slot_start").bind(date).all<{ id: string }>();
  const r = await cancelBookings(c.env, c.executionCtx, results.map((x) => x.id), "Clinic closed", c.get("user").id);
  return c.json({ ok: true, ...r });
});

// ─── Waiting-room TV link ──────────────────────────────────────────────────

settingsRoutes.get("/tv", requirePermission("settings.manage"), async (c) => {
  const row = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'tv'").first<{ value: string }>();
  return c.json({ key: row ? JSON.parse(row.value).key : null });
});

/** Create or replace the TV key. Replacing it turns off any screen using the old link. */
settingsRoutes.post("/tv", requirePermission("settings.manage"), async (c) => {
  const me = c.get("user");
  const key = randomToken(18);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('tv', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at")
      .bind(JSON.stringify({ key }), me.id, nowIso()),
    auditStmt(c.env.DB, me.id, "rotate_tv_key", "setting", "tv"),
  ]);
  return c.json({ key });
});

