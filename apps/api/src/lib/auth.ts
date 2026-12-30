import { effectivePermissions, type Permission, type Role } from "@dsp/shared";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv, AuthUser, Env } from "../env";
import { randomToken, sha256Hex } from "./crypto";
import { nowIso } from "./db";
import { ApiError } from "./http";

export const SESSION_COOKIE = "dsp_session";
/** A staff session lasts 3 days from its last use (sliding), and never more than 30 days in all. */
const SESSION_DAYS = 3;
const SESSION_MAX_DAYS = 30;
/** Write the new expiry at most once an hour, not on every request. */
const SESSION_TOUCH_MS = 3600_000;
const DAY_MS = 86_400_000;

type UserRow = {
  id: string;
  name: string;
  phone: string | null;
  username: string;
  role: Role;
  staff_type: string | null;
  permissions: string;
  active: number;
  must_change_password: number;
  is_doctor?: number | null;
};

export function toAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    username: row.username,
    role: row.role,
    staffType: row.staff_type,
    permissions: effectivePermissions(row.role, JSON.parse(row.permissions || "[]")),
    mustChangePassword: row.must_change_password === 1,
    isDoctor: Boolean(row.is_doctor),
  };
}

function cookieOptions(c: Context<AppEnv>) {
  const insecure = c.env.DEV_INSECURE_COOKIES === "1";
  return { httpOnly: true, secure: !insecure, sameSite: "Strict" as const, path: "/api" };
}

export async function startSession(c: Context<AppEnv>, userId: string) {
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const expires = new Date(Date.now() + SESSION_DAYS * DAY_MS);
  const ts = nowIso();
  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at, user_agent, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, userId, expires.toISOString(), ts, (c.req.header("User-Agent") ?? "").slice(0, 200), ts)
    .run();
  setCookie(c, SESSION_COOKIE, token, { ...cookieOptions(c), expires });
}

export async function endSession(c: Context<AppEnv>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256Hex(token)).run();
  deleteCookie(c, SESSION_COOKIE, cookieOptions(c));
}

/**
 * Loads the logged-in user. Mutating requests must also send
 * `X-Requested-With: dsp-portal`; browsers will not attach that header to a
 * cross-site form post, which together with SameSite=Strict blocks CSRF.
 */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("X-Requested-With") !== "dsp-portal") {
    throw new ApiError(403, "Missing request header");
  }
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) throw new ApiError(401, "Please log in");
  const id = await sha256Hex(token);
  const row = await c.env.DB.prepare(
    `SELECT s.expires_at, s.created_at AS session_created_at, s.last_seen_at, u.id, u.name, u.phone, u.username, u.role, u.staff_type, u.permissions, u.active, u.must_change_password,
            (SELECT 1 FROM doctor_profiles d WHERE d.user_id = u.id) AS is_doctor
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  )
    .bind(id)
    .first<UserRow & { expires_at: string; session_created_at: string; last_seen_at: string | null }>();
  const now = Date.now();
  const hardEnd = row ? new Date(row.session_created_at).getTime() + SESSION_MAX_DAYS * DAY_MS : 0;
  if (!row || row.active !== 1 || new Date(row.expires_at).getTime() < now || hardEnd < now) {
    if (row) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
    throw new ApiError(401, "Session expired, please log in again");
  }
  // Sliding expiry: in use = 3 more days, capped at 30 days from login.
  let renewed: Date | null = null;
  if (!row.last_seen_at || now - new Date(row.last_seen_at).getTime() > SESSION_TOUCH_MS) {
    renewed = new Date(Math.min(now + SESSION_DAYS * DAY_MS, hardEnd));
    await c.env.DB.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?").bind(new Date(now).toISOString(), renewed.toISOString(), id).run();
  }
  const user = toAuthUser(row);
  // Until the temporary password is replaced, only allow the password endpoints.
  if (user.mustChangePassword && !c.req.path.startsWith("/api/auth/")) {
    throw new ApiError(403, "Change your temporary password first", "must_change_password");
  }
  c.set("user", user);
  c.set("sessionId", id);
  await next();
  if (renewed) {
    try {
      setCookie(c, SESSION_COOKIE, token, { ...cookieOptions(c), expires: renewed });
    } catch {
      // A response with locked headers (rare): the cookie is renewed on the next request.
    }
  }
};

/** When the current staff session ends (for /auth/me). */
export async function sessionExpiresAt(c: Context<AppEnv>): Promise<string | null> {
  const r = await c.env.DB.prepare("SELECT expires_at FROM sessions WHERE id = ?").bind(c.get("sessionId")).first<{ expires_at: string }>();
  return r?.expires_at ?? null;
}

// ─── Patient (My bookings) session ─────────────────────────────────────────

export const PATIENT_COOKIE = "dsp_patient";

/** Mobile number of the patient logged in with a WhatsApp code, or null. */
export async function patientSessionPhone(c: Context<AppEnv>): Promise<string | null> {
  const token = getCookie(c, PATIENT_COOKIE);
  if (!token) return null;
  const row = await c.env.DB.prepare("SELECT phone, expires_at FROM patient_sessions WHERE id = ?").bind(await sha256Hex(token)).first<{ phone: string; expires_at: string }>();
  if (!row || new Date(row.expires_at).getTime() < Date.now()) return null;
  return row.phone;
}

// ─── Patient links (prescription, pharmacy bill, lab bill) ─────────────────

/** Links sent to patients work for this long after the document was made, signed or last shared. */
export const SHARE_LINK_DAYS = 180;

/**
 * True when a patient link is too old. `dates` are when the document was made
 * or signed and when staff last shared it; the newest counts. A patient logged
 * in to My bookings on the same mobile number can still open old links.
 */
export async function shareLinkExpired(c: Context<AppEnv>, dates: (string | null | undefined)[], patientPhone: string | null | undefined): Promise<boolean> {
  const newest = Math.max(0, ...dates.filter((d): d is string => Boolean(d)).map((d) => new Date(d).getTime()).filter((n) => Number.isFinite(n)));
  if (Date.now() - newest <= SHARE_LINK_DAYS * DAY_MS) return false;
  const phone = await patientSessionPhone(c);
  return !(phone && patientPhone && phone === patientPhone);
}

/** The response for an old link: the website shows "link expired, open My bookings". */
export const expiredLink = (c: Context<AppEnv>) => c.json({ error: "expired", code: "expired" }, 410);

// ─── Daily clean-up ────────────────────────────────────────────────────────

/** Deletes expired sessions (staff and patient), old OTP codes and old rate-limit counters. */
export async function sweepRetention(db: D1Database) {
  const now = new Date().toISOString();
  const dayAgo = new Date(Date.now() - DAY_MS).toISOString();
  const maxAge = new Date(Date.now() - SESSION_MAX_DAYS * DAY_MS).toISOString();
  const res = await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at < ? OR created_at < ?").bind(now, maxAge),
    db.prepare("DELETE FROM patient_sessions WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM otp_codes WHERE created_at < ?").bind(dayAgo),
    db.prepare("DELETE FROM login_attempts WHERE window_start < ?").bind(dayAgo),
    // Phone-as-scanner pairings (routes/barcodes.ts) last 12 h.
    db.prepare("DELETE FROM scan_relay WHERE pair_id IN (SELECT id FROM scan_pairs WHERE expires_at < ?)").bind(now),
    db.prepare("DELETE FROM scan_pairs WHERE expires_at < ?").bind(now),
  ]);
  const n = (i: number) => res[i]?.meta.changes ?? 0;
  return { sessions: n(0), patientSessions: n(1), otpCodes: n(2), rateLimits: n(3), scanPairs: n(5) };
}

/**
 * Runs sweepRetention once per IST day from the 15-minute cron. The day is
 * claimed with one conditional write, so overlapping cron runs don't both run it.
 */
export async function dailyRetention(env: Env) {
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const claimed = await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('retention_last_run', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE settings.value != excluded.value
     RETURNING key`,
  )
    .bind(JSON.stringify(day), nowIso())
    .first();
  if (!claimed) return { skipped: true as const };
  return { skipped: false as const, ...(await sweepRetention(env.DB)) };
}

export function requirePermission(...perms: Permission[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!perms.every((p) => user.permissions.includes(p))) {
      throw new ApiError(403, "You do not have access to this");
    }
    await next();
  };
}

export function can(c: Context<AppEnv>, perm: Permission): boolean {
  return c.get("user").permissions.includes(perm);
}
