import { normalizeIndianMobile } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { endSession, requireAuth, startSession, toAuthUser } from "../lib/auth";
import { hashPassword, verifyPassword } from "../lib/crypto";
import { auditStmt, clearRateLimit, hitRateLimit, nowIso } from "../lib/db";
import { ApiError, clientIp, readJson } from "../lib/http";

export const authRoutes = new Hono<AppEnv>();

// A real hash, so unknown phones cost the same time as wrong passwords.
const DUMMY_HASH = "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), "Use letters and numbers");

authRoutes.post("/login", async (c) => {
  if (c.req.header("X-Requested-With") !== "dsp-portal") throw new ApiError(403, "Missing request header");
  const body = await readJson(c, z.object({ phone: z.string().min(10).max(16), password: z.string().min(1).max(128) }));
  const phone = normalizeIndianMobile(body.phone);
  const db = c.env.DB;
  const ip = clientIp(c);
  if (!(await hitRateLimit(db, `login:ip:${ip}`, 30, 15))) throw new ApiError(429, "Too many attempts. Wait 15 minutes.");
  if (phone && !(await hitRateLimit(db, `login:phone:${phone}`, 6, 15))) throw new ApiError(429, "Too many attempts for this number. Wait 15 minutes.");

  const row = phone ? await db.prepare("SELECT * FROM users WHERE phone = ?").bind(phone).first<any>() : null;
  const ok = await verifyPassword(body.password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) throw new ApiError(401, "Wrong mobile number or password");
  if (row.active !== 1) throw new ApiError(403, "This account is disabled. Contact the admin.");

  await clearRateLimit(db, `login:phone:${phone}`);
  await startSession(c, row.id);
  await db.batch([
    db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").bind(nowIso(), row.id),
    auditStmt(db, row.id, "login", "user", row.id, { ip }),
  ]);
  return c.json({ user: toAuthUser(row) });
});

authRoutes.post("/logout", async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

authRoutes.get("/me", requireAuth, (c) => c.json({ user: c.get("user") }));

authRoutes.post("/password", requireAuth, async (c) => {
  const body = await readJson(c, z.object({ current: z.string().min(1), next: passwordSchema }));
  const user = c.get("user");
  const db = c.env.DB;
  const row = await db.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(body.current, row.password_hash))) throw new ApiError(401, "Current password is wrong");
  if (body.current === body.next) throw new ApiError(422, "Choose a new password");
  await db.batch([
    db.prepare("UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?").bind(await hashPassword(body.next), nowIso(), user.id),
    // Sign out other devices.
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(user.id, c.get("sessionId")),
    auditStmt(db, user.id, "change_password", "user", user.id),
  ]);
  return c.json({ ok: true });
});
