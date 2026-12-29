/**
 * How a patient gets back to their token after booking:
 *  1. The private link (shown after booking and sent on WhatsApp).
 *  2. Booking ID + mobile number lookup (works without WhatsApp).
 *  3. Mobile number + WhatsApp OTP login, which lists every booking on that number.
 */
import { istNow, normalizeIndianMobile } from "@dsp/shared";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../env";
import { PATIENT_COOKIE, patientSessionPhone } from "../lib/auth";
import { numericCode, randomToken, sha256Hex, timingSafeEqual } from "../lib/crypto";
import { hitRateLimit, nowIso } from "../lib/db";
import { ApiError, clientIp, readJson } from "../lib/http";
import { APPOINTMENT_SELECT, tokenLabel, type AppointmentView } from "../services/booking";
import { activeWhatsApp, sendOtp } from "../services/whatsapp";

export const patientAccessRoutes = new Hono<AppEnv>();

const COOKIE = PATIENT_COOKIE;
const MAX_ATTEMPTS = 5;
const SESSION_DAYS = 30;
const OTP_MINUTES = 10;

function manageUrl(env: AppEnv["Bindings"], a: Pick<AppointmentView, "code" | "manage_token">) {
  return `${env.PUBLIC_SITE_URL}/booking?code=${a.code}&t=${a.manage_token}`;
}

function summary(env: AppEnv["Bindings"], a: AppointmentView) {
  return {
    code: a.code,
    status: a.status,
    verified: Boolean(a.verified_at),
    serviceNameEn: a.service_name_en,
    serviceNameHi: a.service_name_hi,
    date: a.date,
    slotStart: a.slot_start,
    token: tokenLabel(a),
    patientName: a.patient_name,
    manageUrl: manageUrl(env, a),
  };
}

function cookieOpts(c: { env: AppEnv["Bindings"] }) {
  return { httpOnly: true, secure: c.env.DEV_INSECURE_COOKIES !== "1", sameSite: "Lax" as const, path: "/api/public" };
}

/** Booking ID + mobile number. Does not need WhatsApp. */
patientAccessRoutes.post("/lookup", async (c) => {
  const db = c.env.DB;
  if (!(await hitRateLimit(db, `lookup:ip:${clientIp(c)}`, 20, 60))) throw new ApiError(429, "Too many tries. Please wait an hour or call the clinic.");
  const body = await readJson(c, z.object({ code: z.string().trim().min(6).max(8), phone: z.string().min(10).max(16) }));
  const phone = normalizeIndianMobile(body.phone);
  const code = body.code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const a = phone ? await db.prepare(`${APPOINTMENT_SELECT} WHERE a.code = ?`).bind(code).first<AppointmentView>() : null;
  const enc = new TextEncoder();
  if (!a || !phone || !timingSafeEqual(enc.encode(a.patient_phone), enc.encode(phone))) {
    throw new ApiError(404, "No booking matches this ID and mobile number");
  }
  return c.json({ booking: summary(c.env, a) });
});

/** Whether OTP login is available (WhatsApp connected). */
patientAccessRoutes.get("/otp", async (c) => {
  const wa = await activeWhatsApp(c.env).catch(() => null);
  return c.json({ available: Boolean(wa) });
});

patientAccessRoutes.post("/otp/send", async (c) => {
  const db = c.env.DB;
  const body = await readJson(c, z.object({ phone: z.string().min(10).max(16) }));
  const phone = normalizeIndianMobile(body.phone);
  if (!phone) throw new ApiError(422, "phone: Enter a valid 10 digit mobile number");
  if (!(await hitRateLimit(db, `otp:ip:${clientIp(c)}`, 10, 60))) throw new ApiError(429, "Too many codes requested. Please wait an hour.");
  if (!(await hitRateLimit(db, `otp:phone:${phone}`, 3, 60))) throw new ApiError(429, "Too many codes for this number. Please wait an hour.");
  const wa = await activeWhatsApp(c.env).catch(() => null);
  if (!wa) throw new ApiError(503, "WhatsApp login is not available yet. Use your booking ID instead.");

  // Only send (and pay for) a code if this number has booked before. The response is the same
  // either way, so the endpoint cannot be used to find out who is a patient.
  const known = await db.prepare("SELECT 1 FROM patients WHERE phone = ? AND archived = 0 LIMIT 1").bind(phone).first();
  if (known) {
    const code = numericCode(6);
    await db
      .prepare(
        "INSERT INTO otp_codes (phone, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, 0, ?) " +
          "ON CONFLICT(phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, created_at = excluded.created_at",
      )
      .bind(phone, await sha256Hex(`${phone}:${code}`), new Date(Date.now() + OTP_MINUTES * 60_000).toISOString(), nowIso())
      .run();
    try {
      await sendOtp(wa, c.env, phone, code);
    } catch (err) {
      console.error(JSON.stringify({ msg: "otp_send_failed", error: String(err) }));
      throw new ApiError(502, "Could not send the code on WhatsApp. Please try again or use your booking ID.");
    }
  }
  return c.json({ sent: true, expiresInMinutes: OTP_MINUTES });
});

patientAccessRoutes.post("/otp/verify", async (c) => {
  const db = c.env.DB;
  const body = await readJson(c, z.object({ phone: z.string().min(10).max(16), code: z.string().regex(/^\d{6}$/, "Enter the 6 digit code") }));
  const phone = normalizeIndianMobile(body.phone);
  if (!phone) throw new ApiError(422, "phone: Enter a valid 10 digit mobile number");
  // Count the try first, in one conditional statement: parallel guesses can't get past the limit.
  const row = await db
    .prepare("UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = ? AND attempts < ? AND expires_at > ? RETURNING code_hash, attempts")
    .bind(phone, MAX_ATTEMPTS, nowIso())
    .first<{ code_hash: string; attempts: number }>();
  if (!row) {
    const cur = await db.prepare("SELECT expires_at, attempts FROM otp_codes WHERE phone = ?").bind(phone).first<{ expires_at: string; attempts: number }>();
    if (cur && new Date(cur.expires_at).getTime() >= Date.now()) throw new ApiError(429, "Too many wrong codes. Request a new one.");
    throw new ApiError(401, "This code has expired. Request a new one.");
  }
  const enc = new TextEncoder();
  const ok = timingSafeEqual(enc.encode(await sha256Hex(`${phone}:${body.code}`)), enc.encode(row.code_hash));
  if (!ok) throw new ApiError(401, "Wrong code. Please check and try again.");
  // One code, one login: only the request that removes the code gets a session.
  const used = await db.prepare("DELETE FROM otp_codes WHERE phone = ? AND code_hash = ?").bind(phone, row.code_hash).run();
  if (!used.meta.changes) throw new ApiError(401, "This code was already used. Request a new one.");
  const token = randomToken(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  // WhatsApp updates need the patient's own consent (booking form or staff), so logging in doesn't turn them on.
  await db.prepare("INSERT INTO patient_sessions (id, phone, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(await sha256Hex(token), phone, expires.toISOString(), nowIso()).run();
  setCookie(c, COOKIE, token, { ...cookieOpts(c), expires });
  return c.json({ ok: true });
});

async function sessionPhone(c: any): Promise<string> {
  if (!getCookie(c, COOKIE)) throw new ApiError(401, "Please log in");
  const phone = await patientSessionPhone(c);
  if (!phone) throw new ApiError(401, "Please log in again");
  return phone;
}

patientAccessRoutes.get("/me/bookings", async (c) => {
  const phone = await sessionPhone(c);
  const today = istNow().date;
  const { results } = await c.env.DB.prepare(`${APPOINTMENT_SELECT} WHERE p.phone = ? ORDER BY a.date DESC, a.slot_start DESC LIMIT 50`).bind(phone).all<AppointmentView>();
  c.header("Cache-Control", "no-store");
  return c.json({
    phoneLast4: phone.slice(-4),
    upcoming: results.filter((a) => a.date >= today && a.status !== "cancelled" && a.status !== "completed").reverse().map((a) => summary(c.env, a)),
    past: results.filter((a) => a.date < today || a.status === "cancelled" || a.status === "completed").map((a) => summary(c.env, a)),
  });
});

patientAccessRoutes.post("/me/logout", async (c) => {
  const token = getCookie(c, COOKIE);
  if (token) await c.env.DB.prepare("DELETE FROM patient_sessions WHERE id = ?").bind(await sha256Hex(token)).run();
  deleteCookie(c, COOKIE, cookieOpts(c));
  return c.json({ ok: true });
});
