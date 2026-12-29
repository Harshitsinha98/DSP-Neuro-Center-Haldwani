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

/** Throws 403 when a doctor limited to their own patients opens someone else's file. */
export async function assertPatientAccess(c: Context<AppEnv>, patientId: string) {
  const access = await accessFor(c);
  if (access.scope === "assigned" && !(await isAssigned(c.env.DB, c.get("user").id, patientId))) {
    throw new ApiError(403, "This patient has not been sent to you");
  }
  return access;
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
