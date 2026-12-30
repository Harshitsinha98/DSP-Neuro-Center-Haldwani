import { ALL_PERMISSIONS, DEPARTMENT_KEYS, effectivePermissions, type Role, DOCTOR_FORBIDDEN, DOCTOR_PRESETS, RECORD_SECTIONS, type RecordSection, ROLES, STAFF_TYPE_DEPARTMENTS, type Department, STAFF_FORBIDDEN, STAFF_TYPES, STAFF_TYPE_PRESETS, canCreateRole, normalizeIndianMobile, type Permission } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../lib/auth";
import { hashPassword, newId, randomBytes } from "../lib/crypto";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { profileView, type DoctorProfileRow } from "../services/doctors";

export const staffRoutes = new Hono<AppEnv>();
staffRoutes.use("*", requirePermission("staff.manage"));

const departmentList = z.array(z.enum(DEPARTMENT_KEYS as [Department, ...Department[]])).max(DEPARTMENT_KEYS.length);
const permissionList = z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])).max(ALL_PERMISSIONS.length);

export const doctorSchema = z.object({
  nameHi: z.string().trim().max(80).default(""),
  specialityEn: z.string().trim().max(80).default(""),
  specialityHi: z.string().trim().max(80).default(""),
  degreesEn: z.string().trim().max(120).default(""),
  degreesHi: z.string().trim().max(120).default(""),
  titleEn: z.string().trim().max(120).default(""),
  titleHi: z.string().trim().max(120).default(""),
  regNo: z.string().trim().max(60).default(""),
  linesEn: z.array(z.string().trim().max(120)).max(4).default([]),
  linesHi: z.array(z.string().trim().max(120)).max(4).default([]),
  feeMode: z.enum(["none", "extra"]).default("none"),
  fee: z.number().int().min(0).max(100_000).nullable().default(null),
  isPrimary: z.boolean().optional(), // the clinic's main doctor: general OPD and visits not tied to anyone
  recordAccess: z
    .object({ scope: z.enum(["all", "assigned"]), hide: z.array(z.enum(Object.keys(RECORD_SECTIONS) as [RecordSection, ...RecordSection[]])).max(10) })
    .default({ scope: "all", hide: [] }),
});
type DoctorInput = z.infer<typeof doctorSchema>;

export function upsertDoctor(db: D1Database, userId: string, d: DoctorInput) {
  const ts = nowIso();
  if (d.feeMode === "extra" && !d.fee) throw new ApiError(422, "Enter the doctor's fee, or choose no extra fee");
  return db
    .prepare(
      `INSERT INTO doctor_profiles (user_id, name_hi, speciality_en, speciality_hi, degrees_en, degrees_hi, title_en, title_hi, reg_no, lines_en, lines_hi, fee_mode, fee, record_access, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET name_hi = excluded.name_hi, speciality_en = excluded.speciality_en, speciality_hi = excluded.speciality_hi,
         degrees_en = excluded.degrees_en, degrees_hi = excluded.degrees_hi, title_en = excluded.title_en, title_hi = excluded.title_hi, reg_no = excluded.reg_no,
         lines_en = excluded.lines_en, lines_hi = excluded.lines_hi, fee_mode = excluded.fee_mode, fee = excluded.fee, record_access = excluded.record_access, updated_at = excluded.updated_at`,
    )
    .bind(userId, d.nameHi, d.specialityEn, d.specialityHi, d.degreesEn, d.degreesHi, d.titleEn, d.titleHi, d.regNo, JSON.stringify(d.linesEn.filter(Boolean)), JSON.stringify(d.linesHi.filter(Boolean)), d.feeMode, d.feeMode === "extra" ? d.fee : null, JSON.stringify(d.recordAccess), ts, ts);
}

function cleanDoctorPermissions(perms: Permission[], granter: Permission[]): Permission[] {
  return [...new Set(perms)].filter((p) => !DOCTOR_FORBIDDEN.includes(p) && granter.includes(p));
}

/**
 * Readable temporary password, e.g. "Neuro-7kq2-m9xd-4hra": 12 random
 * characters from a 32-letter alphabet without look-alikes (no i, l, o, u),
 * so 60 bits. Must be changed at first login. scripts/create-admin.mjs makes the same.
 */
const TEMP_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export function tempPassword() {
  // 256 is a multiple of 32, so masking a byte keeps every character equally likely.
  const chars = [...randomBytes(12)].map((b) => TEMP_ALPHABET[b & 31]).join("");
  return `Neuro-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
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
  const { results: profiles } = await c.env.DB.prepare("SELECT * FROM doctor_profiles").all<DoctorProfileRow>();
  const byUser = new Map(profiles.map((p) => [p.user_id, profileView(p)]));
  return c.json({
    users: results.map((u) => ({ ...u, permissions: JSON.parse(u.permissions), departments: JSON.parse(u.departments || "[]"), active: u.active === 1, must_change_password: u.must_change_password === 1, doctor: byUser.get(u.id) ?? null })),
    doctorPresets: DOCTOR_PRESETS,
    doctorForbidden: DOCTOR_FORBIDDEN,
    recordSections: RECORD_SECTIONS,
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
      doctor: doctorSchema.optional(),
    }),
  );
  if (!canCreateRole(me.role, body.role)) throw new ApiError(403, "You can only create staff accounts");
  const phone = body.phone?.trim() ? normalizeIndianMobile(body.phone) : null;
  if (body.phone?.trim() && !phone) throw new ApiError(422, "phone: Enter a valid mobile number");
  const db = c.env.DB;
  if (await usernameTaken(db, body.username)) throw new ApiError(409, "This username is already taken");
  if (phone && (await db.prepare("SELECT 1 FROM users WHERE phone = ?").bind(phone).first())) throw new ApiError(409, "An account with this mobile number already exists");

  const staffType = body.role === "staff" ? (body.staffType ?? "reception") : null;
  const permissions =
    body.role === "staff"
      ? cleanStaffPermissions(body.permissions ?? STAFF_TYPE_PRESETS[staffType!], me.permissions)
      : body.role === "doctor"
        ? cleanDoctorPermissions(body.permissions ?? DOCTOR_PRESETS.visiting, me.permissions)
        : [];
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
    ...(body.role === "doctor" ? [upsertDoctor(db, id, doctorSchema.parse(body.doctor ?? {}))] : []),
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
      doctor: doctorSchema.optional(),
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
  if (target.role === "doctor" && body.permissions !== undefined) (sets.push("permissions = ?"), values.push(JSON.stringify(cleanDoctorPermissions(body.permissions, me.permissions))));
  if (body.departments !== undefined) (sets.push("departments = ?"), values.push(JSON.stringify(body.departments)));
  if (body.active !== undefined) (sets.push("active = ?"), values.push(body.active ? 1 : 0));
  if (body.doctor && me.role === "admin" && target.role !== "staff") {
    await upsertDoctor(db, target.id, body.doctor).run();
    if (body.doctor.isPrimary) await db.batch([db.prepare("UPDATE doctor_profiles SET is_primary = CASE WHEN user_id = ? THEN 1 ELSE 0 END").bind(target.id)]);
  }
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
  const db = c.env.DB;
  // A non-admin may only reset someone with no rights they don't have themselves;
  // resetting anyone else (an admin, a doctor, staff with more rights) is for the admin.
  if (me.role !== "admin") {
    const row = await db.prepare("SELECT role, permissions FROM users WHERE id = ?").bind(target.id).first<{ role: Role; permissions: string }>();
    const theirs = effectivePermissions(row!.role, JSON.parse(row!.permissions || "[]"));
    if (row!.role !== "staff" || theirs.some((p) => !me.permissions.includes(p))) {
      throw new ApiError(403, "Only the admin can reset this password");
    }
  }
  const password = tempPassword();
  await db.batch([
    db.prepare("UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?").bind(await hashPassword(password), nowIso(), target.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(target.id),
    auditStmt(db, me.id, "reset_password", "user", target.id),
  ]);
  return c.json({ temporaryPassword: password });
});

