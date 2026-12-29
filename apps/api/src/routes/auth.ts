import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { endSession, requireAuth, sessionExpiresAt, startSession, toAuthUser } from "../lib/auth";
import { hashPassword, verifyPassword } from "../lib/crypto";
import { auditStmt, clearRateLimit, hitRateLimit, nowIso } from "../lib/db";
import { ApiError, clientIp, readJson } from "../lib/http";
import { getProfile, profileView } from "../services/doctors";
import { doctorSchema, upsertDoctor } from "./staff";

export const authRoutes = new Hono<AppEnv>();

// A real hash, so unknown usernames cost the same time as wrong passwords.
const DUMMY_HASH = "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), "Use letters and numbers");

authRoutes.post("/login", async (c) => {
  if (c.req.header("X-Requested-With") !== "dsp-portal") throw new ApiError(403, "Missing request header");
  const body = await readJson(c, z.object({ username: z.string().trim().min(1).max(40), password: z.string().min(1).max(128) }));
  const username = body.username.toLowerCase();
  const db = c.env.DB;
  const ip = clientIp(c);
  if (!(await hitRateLimit(db, `login:ip:${ip}`, 30, 15))) throw new ApiError(429, "Too many attempts. Wait 15 minutes.");
  // Locked per username + network, so someone guessing "reception" from one place doesn't lock out the real reception desk.
  const userKey = `login:user:${username}:ip:${ip}`;
  if (!(await hitRateLimit(db, userKey, 6, 15))) throw new ApiError(429, "Too many attempts for this username. Wait 15 minutes.");

  const row = await db.prepare("SELECT u.*, (SELECT 1 FROM doctor_profiles d WHERE d.user_id = u.id) AS is_doctor FROM users u WHERE u.username = ?").bind(username).first<any>();
  const ok = await verifyPassword(body.password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) throw new ApiError(401, "Wrong username or password");
  if (row.active !== 1) throw new ApiError(403, "This account is disabled. Contact the admin.");

  await clearRateLimit(db, userKey);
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

authRoutes.get("/me", requireAuth, async (c) => c.json({ user: c.get("user"), expiresAt: await sessionExpiresAt(c) }));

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

/** Admin edits their own doctor profile (letterhead block); everything else about their account stays as is. */
authRoutes.put("/doctor-profile", requireAuth, async (c) => {
  const me = c.get("user");
  if (me.role !== "admin" && me.role !== "doctor") throw new ApiError(403, "Only doctors have a profile");
  const body = await readJson(c, doctorSchema);
  const db = c.env.DB;
  if (me.role === "doctor") {
    // A doctor may change their letterhead, not their own fee or record access.
    const cur = await db.prepare("SELECT fee_mode, fee, record_access FROM doctor_profiles WHERE user_id = ?").bind(me.id).first<{ fee_mode: "none" | "extra"; fee: number | null; record_access: string }>();
    body.feeMode = cur?.fee_mode ?? "none";
    body.fee = cur?.fee ?? null;
    body.recordAccess = cur ? JSON.parse(cur.record_access) : { scope: "all", hide: [] };
  }
  await db.batch([upsertDoctor(db, me.id, body), auditStmt(db, me.id, "update_profile", "user", me.id)]);
  return c.json({ ok: true });
});

authRoutes.get("/doctor-profile", requireAuth, async (c) => {
  const p = await getProfile(c.env.DB, c.get("user").id);
  return c.json({ doctor: p ? profileView(p) : null });
});
