/**
 * Doctors: profile (letterhead block), referral fee, and what part of a
 * patient's file each doctor may see. The clinic's own doctor is "primary"
 * and owns every visit that isn't assigned to someone else.
 */
import { FULL_ACCESS, RECORD_SECTIONS, type RecordAccess, type RecordSection } from "@dsp/shared";

import type { Context } from "hono";
import type { AppEnv, AuthUser } from "../env";
import { ApiError } from "../lib/http";

export type DoctorProfileRow = {
  user_id: string;
  name_hi: string;
  speciality_en: string;
  speciality_hi: string;
  degrees_en: string;
  degrees_hi: string;
  title_en: string;
  title_hi: string;
  reg_no: string;
  lines_en: string;
  lines_hi: string;
  is_primary: number;
  fee_mode: "none" | "extra";
  fee: number | null;
  record_access: string;
};

export type DoctorProfile = ReturnType<typeof profileView>;

export function profileView(p: DoctorProfileRow) {
  return {
    nameHi: p.name_hi,
    specialityEn: p.speciality_en,
    specialityHi: p.speciality_hi,
    degreesEn: p.degrees_en,
    degreesHi: p.degrees_hi,
    titleEn: p.title_en,
    titleHi: p.title_hi,
    regNo: p.reg_no,
    linesEn: JSON.parse(p.lines_en || "[]") as string[],
    linesHi: JSON.parse(p.lines_hi || "[]") as string[],
    isPrimary: p.is_primary === 1,
    feeMode: p.fee_mode,
    fee: p.fee,
    recordAccess: parseAccess(p.record_access),
  };
}

export function parseAccess(raw: string | null | undefined): RecordAccess {
  try {
    const v = JSON.parse(raw || "") as RecordAccess;
    return { scope: v.scope === "assigned" ? "assigned" : "all", hide: (v.hide ?? []).filter((h): h is RecordSection => h in RECORD_SECTIONS) };
  } catch {
    return FULL_ACCESS;
  }
}

/** SQL for "which doctor owns this visit": the visit's, else the service's, else the primary doctor. */
export const VISIT_DOCTOR_SQL = "COALESCE(a.doctor_id, s.doctor_id, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1))";

export async function primaryDoctorId(db: D1Database) {
  const r = await db.prepare("SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1").first<{ user_id: string }>();
  return r?.user_id ?? null;
}

export async function getProfile(db: D1Database, userId: string): Promise<DoctorProfileRow | null> {
  return db.prepare("SELECT * FROM doctor_profiles WHERE user_id = ?").bind(userId).first<DoctorProfileRow>();
}

/** The record access that applies to the current user. Admins and staff are governed by permissions only. */
export async function accessFor(c: Context<AppEnv>): Promise<RecordAccess & { restricted: boolean }> {
  const me: AuthUser = c.get("user");
  if (me.role !== "doctor") return { ...FULL_ACCESS, restricted: false };
  const p = await getProfile(c.env.DB, me.id);
  const a = parseAccess(p?.record_access);
  return { ...a, restricted: a.scope === "assigned" || a.hide.length > 0 };
}

/** Is this patient "assigned" to the doctor: one of their visits, or referred to them? */
export async function isAssigned(db: D1Database, doctorId: string, patientId: string) {
  const r = await db
    .prepare(
      `SELECT 1 FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.patient_id = ? AND ${VISIT_DOCTOR_SQL} = ?
       UNION SELECT 1 FROM tasks WHERE patient_id = ? AND kind = 'consult' AND assigned_to = ? LIMIT 1`,
    )
    .bind(patientId, doctorId, patientId, doctorId)
    .first();
  return Boolean(r);
}

/**
 * Throws 403 when a doctor limited to their own patients opens someone else's
 * file, or (with `section`) a part of the file the admin hid from them.
 * Admins, staff and doctors with full access pass straight through.
 */
export async function assertPatientAccess(c: Context<AppEnv>, patientId: string, section?: RecordSection) {
  const access = await accessFor(c);
  if (access.scope === "assigned" && !(await isAssigned(c.env.DB, c.get("user").id, patientId))) {
    throw new ApiError(403, "This patient has not been sent to you");
  }
  if (section && access.hide.includes(section)) throw new ApiError(403, `${RECORD_SECTIONS[section]} are hidden for your account`);
  return access;
}

/** The same rule for a visit (appointment id). Returns the patient id with the access. */
export async function assertVisitAccess(c: Context<AppEnv>, appointmentId: string, section?: RecordSection) {
  const row = await c.env.DB.prepare("SELECT patient_id FROM appointments WHERE id = ?").bind(appointmentId).first<{ patient_id: string }>();
  if (!row) throw new ApiError(404, "Visit not found");
  return { patientId: row.patient_id, access: await assertPatientAccess(c, row.patient_id, section) };
}

/**
 * Patients "assigned" to doctor `?` (bind the doctor id twice), as a subquery
 * with its own aliases so it can sit inside queries that already use a / s.
 * Same rule as isAssigned().
 */
const ASSIGNED_PATIENTS_SQL = `SELECT a2.patient_id FROM appointments a2 JOIN services s2 ON s2.id = a2.service_id
  WHERE COALESCE(a2.doctor_id, s2.doctor_id, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1)) = ?
  UNION SELECT patient_id FROM tasks WHERE kind = 'consult' AND assigned_to = ?`;

/**
 * For lists of visits / patients: an SQL fragment (" AND <col> IN (...)") that
 * keeps only the current doctor's patients when they are limited to assigned
 * patients, else "". Use with accessFor().
 */
export function patientScope(c: Context<AppEnv>, access: RecordAccess, col = "a.patient_id"): { sql: string; binds: string[] } {
  if (access.scope !== "assigned") return { sql: "", binds: [] };
  const id = c.get("user").id;
  return { sql: ` AND ${col} IN (${ASSIGNED_PATIENTS_SQL})`, binds: [id, id] };
}

/** Blanks the phone fields of list rows when the admin hid contact details from this doctor. */
export function redactRows<T extends Record<string, unknown>>(access: RecordAccess, rows: T[], phoneFields: string[] = ["patient_phone"]): T[] {
  const hideContact = access.hide.includes("contact");
  if (!hideContact) return rows;
  return rows.map((r) => {
    const out: Record<string, unknown> = { ...r };
    for (const f of phoneFields) if (f in out) out[f] = null;
    return out as T;
  });
}

/** Letterhead fields for a prescription: clinic pad, with the signing doctor's own block. */
export function padFor(pad: Record<string, unknown>, doctorName: string, p: DoctorProfileRow | null) {
  if (!p) return pad;
  const v = profileView(p);
  return {
    ...pad,
    doctorNameEn: doctorName,
    doctorNameHi: v.nameHi || doctorName,
    degreesEn: v.degreesEn,
    degreesHi: v.degreesHi || v.degreesEn,
    titleEn: v.titleEn || v.specialityEn,
    titleHi: v.titleHi || v.specialityHi,
    regNo: v.regNo,
    linesEn: v.linesEn,
    linesHi: v.linesHi,
  };
}
