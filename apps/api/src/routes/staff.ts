import { ALL_PERMISSIONS, DEPARTMENT_KEYS, ROLES, STAFF_TYPE_DEPARTMENTS, type Department, STAFF_FORBIDDEN, STAFF_TYPES, STAFF_TYPE_PRESETS, canCreateRole, normalizeIndianMobile, type Permission } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../lib/auth";
import { hashPassword, newId, randomBytes } from "../lib/crypto";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";

export const staffRoutes = new Hono<AppEnv>();
staffRoutes.use("*", requirePermission("staff.manage"));

const departmentList = z.array(z.enum(DEPARTMENT_KEYS as [Department, ...Department[]])).max(DEPARTMENT_KEYS.length);
const permissionList = z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])).max(ALL_PERMISSIONS.length);

/** Readable temporary password, e.g. "Neuro-4827-kt". Must be changed at first login. */
function tempPassword() {
  const b = randomBytes(4);
  const digits = String(((b[0]! << 8) | b[1]!) % 10000).padStart(4, "0");
  const letters = "abcdefghjkmnpqrstuvwxyz";
  return `Neuro-${digits}-${letters[b[2]! % letters.length]}${letters[b[3]! % letters.length]}`;
}

/** Login name: 3-30 lowercase letters, digits, dot, dash or underscore, starting with a letter. */
const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9._-]{2,29}$/, "Username: 3-30 letters or numbers, starting with a letter (dot, dash and underscore allowed)");

async function usernameTaken(db: D1Database, username: string, exceptId?: string) {
  return Boolean(await db.prepare("SELECT 1 FROM users WHERE username = ? AND id != ?").bind(username, exceptId ?? "").first());
}

function cleanStaffPermissions(perms: Permission[], granter: Permission[]): Permission[] {
  // Staff can't receive restricted rights, and nobody can grant what they don't have.
  return [...new Set(perms)].filter((p) => !STAFF_FORBIDDEN.includes(p) && granter.includes(p));
}

staffRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, name, username, phone, email, role, staff_type, permissions, departments, active, must_change_password, created_at, last_login_at FROM users ORDER BY active DESC, role, name",
  ).all<any>();
  return c.json({
    users: results.map((u) => ({ ...u, permissions: JSON.parse(u.permissions), departments: JSON.parse(u.departments || "[]"), active: u.active === 1, must_change_password: u.must_change_password === 1 })),
    departmentPresets: STAFF_TYPE_DEPARTMENTS,
    presets: STAFF_TYPE_PRESETS,
    forbidden: STAFF_FORBIDDEN,
  });
});

staffRoutes.post("/", async (c) => {
  const me = c.get("user");
  const body = await readJson(
    c,
    z.object({
      name: z.string().trim().min(2).max(80),
      username: usernameSchema,
      phone: z.string().max(16).optional().nullable(),
      email: z.string().email().optional().nullable(),
      role: z.enum(ROLES),
      staffType: z.enum(STAFF_TYPES).optional().nullable(),
      permissions: permissionList.optional(),
      departments: departmentList.optional(),
    }),
  );
  if (!canCreateRole(me.role, body.role)) throw new ApiError(403, "You can only create staff accounts");
  const phone = body.phone?.trim() ? normalizeIndianMobile(body.phone) : null;
  if (body.phone?.trim() && !phone) throw new ApiError(422, "phone: Enter a valid mobile number");
  const db = c.env.DB;
  if (await usernameTaken(db, body.username)) throw new ApiError(409, "This username is already taken");
  if (phone && (await db.prepare("SELECT 1 FROM users WHERE phone = ?").bind(phone).first())) throw new ApiError(409, "An account with this mobile number already exists");

  const staffType = body.role === "staff" ? (body.staffType ?? "reception") : null;
  const permissions = body.role === "staff" ? cleanStaffPermissions(body.permissions ?? STAFF_TYPE_PRESETS[staffType!], me.permissions) : [];
  const departments = body.role === "staff" ? (body.departments ?? STAFF_TYPE_DEPARTMENTS[staffType!] ?? []) : [];
  const password = tempPassword();
  const id = newId("usr");
  const ts = nowIso();
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (id, name, username, phone, email, password_hash, role, staff_type, permissions, departments, active, must_change_password, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?)`,
      )
      .bind(id, body.name, body.username, phone, body.email ?? null, await hashPassword(password), body.role, staffType, JSON.stringify(permissions), JSON.stringify(departments), me.id, ts, ts),
    auditStmt(db, me.id, "create", "user", id, { role: body.role, staffType, permissions }),
  ]);
  // The temporary password is shown once to the creator and never stored in plain text.
  return c.json({ id, username: body.username, temporaryPassword: password }, 201);
});

async function loadTarget(c: any, id: string) {
  const me = c.get("user");
  const row = await c.env.DB.prepare("SELECT id, role FROM users WHERE id = ?").bind(id).first();
  if (!row) throw new ApiError(404, "User not found");
  if (row.id === me.id) throw new ApiError(422, "Use your profile to change your own account");
  if (!canCreateRole(me.role, row.role)) throw new ApiError(403, "You can only manage staff accounts");
  return row as { id: string; role: string };
}

staffRoutes.patch("/:id", async (c) => {
  const me = c.get("user");
  const target = await loadTarget(c, c.req.param("id"));
  const body = await readJson(
    c,
    z.object({
      name: z.string().trim().min(2).max(80).optional(),
      username: usernameSchema.optional(),
      phone: z.string().max(16).nullable().optional(),
      email: z.string().email().nullable().optional(),
      staffType: z.enum(STAFF_TYPES).optional(),
      permissions: permissionList.optional(),
      departments: departmentList.optional(),
      active: z.boolean().optional(),
    }),
  );
  const db = c.env.DB;
  const sets: string[] = [];
  const values: unknown[] = [];
  if (body.name !== undefined) (sets.push("name = ?"), values.push(body.name));
  if (body.username !== undefined) {
    if (await usernameTaken(db, body.username, target.id)) throw new ApiError(409, "This username is already taken");
    sets.push("username = ?");
    values.push(body.username);
  }
  if (body.phone !== undefined) {
    const phone = body.phone?.trim() ? normalizeIndianMobile(body.phone) : null;
    if (body.phone?.trim() && !phone) throw new ApiError(422, "phone: Enter a valid mobile number");
    if (phone && await db.prepare("SELECT 1 FROM users WHERE phone = ? AND id != ?").bind(phone, target.id).first()) throw new ApiError(409, "An account with this mobile number already exists");
    sets.push("phone = ?");
    values.push(phone);
  }
  if (body.email !== undefined) (sets.push("email = ?"), values.push(body.email));
  if (target.role === "staff" && body.staffType !== undefined) (sets.push("staff_type = ?"), values.push(body.staffType));
  if (target.role === "staff" && body.permissions !== undefined) (sets.push("permissions = ?"), values.push(JSON.stringify(cleanStaffPermissions(body.permissions, me.permissions))));
  if (body.departments !== undefined) (sets.push("departments = ?"), values.push(JSON.stringify(body.departments)));
  if (body.active !== undefined) (sets.push("active = ?"), values.push(body.active ? 1 : 0));
  if (sets.length === 0) return c.json({ ok: true });
  sets.push("updated_at = ?");
  values.push(nowIso());
  const stmts = [
    db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(...values, target.id),
    auditStmt(db, me.id, "update", "user", target.id, body),
  ];
  if (body.active === false) stmts.push(db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id));
  await db.batch(stmts);
  return c.json({ ok: true });
});

staffRoutes.post("/:id/reset-password", async (c) => {
  const me = c.get("user");
  const target = await loadTarget(c, c.req.param("id"));
  const password = tempPassword();
  const db = c.env.DB;
  await db.batch([
    db.prepare("UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?").bind(await hashPassword(password), nowIso(), target.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id),
    auditStmt(db, me.id, "reset_password", "user", target.id),
  ]);
  return c.json({ temporaryPassword: password });
});
