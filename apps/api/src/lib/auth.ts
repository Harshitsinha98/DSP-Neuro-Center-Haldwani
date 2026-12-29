import { effectivePermissions, type Permission, type Role } from "@dsp/shared";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv, AuthUser } from "../env";
import { randomToken, sha256Hex } from "./crypto";
import { nowIso } from "./db";
import { ApiError } from "./http";

export const SESSION_COOKIE = "dsp_session";
const SESSION_DAYS = 3;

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
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)")
    .bind(id, userId, expires.toISOString(), nowIso(), (c.req.header("User-Agent") ?? "").slice(0, 200))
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
    `SELECT s.expires_at, u.id, u.name, u.phone, u.username, u.role, u.staff_type, u.permissions, u.active, u.must_change_password,
            (SELECT 1 FROM doctor_profiles d WHERE d.user_id = u.id) AS is_doctor
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  )
    .bind(id)
    .first<UserRow & { expires_at: string }>();
  if (!row || row.active !== 1 || new Date(row.expires_at).getTime() < Date.now()) {
    if (row) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
    throw new ApiError(401, "Session expired, please log in again");
  }
  const user = toAuthUser(row);
  // Until the temporary password is replaced, only allow the password endpoints.
  if (user.mustChangePassword && !c.req.path.startsWith("/api/auth/")) {
    throw new ApiError(403, "Change your temporary password first", "must_change_password");
  }
  c.set("user", user);
  c.set("sessionId", id);
  await next();
};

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
