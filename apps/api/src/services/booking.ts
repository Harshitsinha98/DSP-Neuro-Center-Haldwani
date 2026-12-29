import {
  SEAT_HOLDING,
  addDays,
  bookingCode,
  istNow,
  planDay,
  tokenFor,
  type BookingSource,
  type DayPlan,
  type Gender,
  type SlotRules,
} from "@dsp/shared";
import { newId, randomBytes, randomToken } from "../lib/crypto";
import { getSettings, nowIso, rulesForService, type ServiceRow } from "../lib/db";
import { ApiError } from "../lib/http";
import { scheduleAppointmentReminders } from "./notifications";

const HOLDING_SQL = SEAT_HOLDING.map((s) => `'${s}'`).join(",");

export async function getService(db: D1Database, idOrSlug: string): Promise<ServiceRow> {
  const row = await db
    .prepare("SELECT * FROM services WHERE (id = ? OR slug = ?) AND active = 1")
    .bind(idOrSlug, idOrSlug)
    .first<ServiceRow>();
  if (!row) throw new ApiError(404, "Service not found");
  return row;
}

export async function loadDayPlan(
  db: D1Database,
  service: ServiceRow,
  date: string,
  opts: { leadMinutes?: number } = {},
): Promise<{ plan: DayPlan; rules: SlotRules }> {
  const s = await getSettings(db, ["schedule", "slot_rules"]);
  const rules = rulesForService(s.slot_rules, service);
  const [{ results: counts }, { results: closures }] = await Promise.all([
    db
      .prepare(
        `SELECT slot_start, COUNT(*) AS n FROM appointments
         WHERE date = ? AND service_id = ? AND status IN (${HOLDING_SQL}) GROUP BY slot_start`,
      )
      .bind(date, service.id)
      .all<{ slot_start: string; n: number }>(),
    db.prepare("SELECT date, reason FROM closures WHERE date = ?").bind(date).all<{ date: string; reason: string }>(),
  ]);
  const bookedBySlot = Object.fromEntries(counts.map((r) => [r.slot_start, r.n]));
  const plan = planDay({ date, schedule: s.schedule, rules, closures, bookedBySlot, now: istNow(), leadMinutes: opts.leadMinutes });
  return { plan, rules };
}

export type PatientInput = { name: string; phone: string; age?: number | null; gender?: Gender | null; address?: string | null };

export async function nextPatientUid(db: D1Database): Promise<string> {
  // If the counter row is missing (e.g. after clearing test data), restart it after the highest number in use.
  await db
    .prepare("INSERT OR IGNORE INTO counters (name, value) SELECT 'patient_uid', COALESCE(MAX(CAST(substr(uid, -5) AS INTEGER)), 0) FROM patients")
    .run();
  const row = await db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'patient_uid' RETURNING value").first<{ value: number }>();
  if (!row) throw new Error("patient_uid counter missing");
  const yy = istNow().date.slice(2, 4);
  return `DSP-${yy}-${String(row.value).padStart(5, "0")}`;
}

/**
 * Families in India often share one mobile number, so a patient is matched on
 * phone + name. A different name on the same phone becomes a new patient.
 */
export async function findOrCreatePatient(db: D1Database, input: PatientInput, createdBy: string | null) {
  const existing = await db
    .prepare("SELECT id, uid FROM patients WHERE phone = ? AND lower(trim(name)) = lower(trim(?)) AND archived = 0 LIMIT 1")
    .bind(input.phone, input.name)
    .first<{ id: string; uid: string }>();
  if (existing) {
    if (input.age || input.gender) {
      await db
        .prepare("UPDATE patients SET age = COALESCE(?, age), gender = COALESCE(?, gender), updated_at = ? WHERE id = ?")
        .bind(input.age ?? null, input.gender ?? null, nowIso(), existing.id)
        .run();
    }
    return { ...existing, created: false };
  }
  const id = newId("pat");
  const uid = await nextPatientUid(db);
  const ts = nowIso();
  await db
    .prepare(
      `INSERT INTO patients (id, uid, name, phone, age, gender, address, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, uid, input.name.trim(), input.phone, input.age ?? null, input.gender ?? null, input.address ?? null, createdBy, ts, ts)
    .run();
  return { id, uid, created: true };
}

/** OPD visits within the validity window after a paid consultation count as follow-ups. */
async function isFollowup(db: D1Database, patientId: string, service: ServiceRow, date: string): Promise<boolean> {
  if (service.category !== "consultation") return false;
  const { reminders } = await getSettings(db, ["reminders"]);
  const since = addDays(date, -reminders.validityDays);
  const row = await db
    .prepare(
      `SELECT 1 FROM appointments WHERE patient_id = ? AND service_id = ? AND status = 'completed'
       AND is_followup = 0 AND date >= ? AND date < ? LIMIT 1`,
    )
    .bind(patientId, service.id, since, date)
    .first();
  return Boolean(row);
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

export type CreateAppointmentInput = {
  service: ServiceRow;
  date: string;
  slotStart: string;
  patientId: string;
  source: BookingSource;
  complaint?: string | null;
  referred?: boolean;
  createdBy: string | null;
  verified: boolean;
  /** Staff may add a walk-in to a full slot; the token goes after the day's regular tokens. */
  allowOverbook?: boolean;
  /** Staff may book inside the lead-time window or a slot that already started today. */
  ignoreLeadTime?: boolean;
};

export async function createAppointment(db: D1Database, input: CreateAppointmentInput) {
  const { service, date, slotStart } = input;
  const { plan, rules } = await loadDayPlan(db, service, date, { leadMinutes: input.ignoreLeadTime ? -24 * 60 : undefined });
  if (!plan.open) throw new ApiError(409, plan.closedReason ? `Clinic closed: ${plan.closedReason}` : "Clinic is closed on this day");
  const slots = plan.sessions.flatMap((s) => s.slots);
  const slot = slots.find((s) => s.start === slotStart);
  if (!slot) throw new ApiError(422, "This time is not in the clinic schedule");
  if (!input.ignoreLeadTime && !slot.bookable && slot.available > 0) throw new ApiError(409, "This time has passed, please pick a later slot");

  const followup = await isFollowup(db, input.patientId, service, date);
  const ts = nowIso();
  const status = input.verified ? "confirmed" : "booked";

  for (let attempt = 0; attempt < 4; attempt++) {
    const { results: taken } = await db
      .prepare(
        `SELECT token_no FROM appointments WHERE date = ? AND service_id = ? AND status != 'cancelled'`,
      )
      .bind(date, service.id)
      .all<{ token_no: number }>();
    const used = new Set(taken.map((t) => t.token_no));
    let token: number | null = null;
    for (let seat = 1; seat <= rules.patientsPerSlot; seat++) {
      const candidate = tokenFor(slot.index, seat, rules.patientsPerSlot);
      if (!used.has(candidate)) {
        token = candidate;
        break;
      }
    }
    const heldInSlot = slot.booked;
    if (token === null || heldInSlot >= rules.patientsPerSlot) {
      if (!input.allowOverbook) throw new ApiError(409, "This slot just filled up, please pick another time", "slot_full");
      const regularMax = slots.length * rules.patientsPerSlot;
      token = Math.max(regularMax, ...used) + 1;
    }

    const id = newId("apt");
    const code = bookingCode(randomBytes(6));
    try {
      await db
        .prepare(
          `INSERT INTO appointments (id, code, manage_token, patient_id, service_id, date, slot_start, slot_end, token_no,
             status, source, complaint, referred, is_followup, verified_at, status_changed_at, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          code,
          randomToken(18),
          input.patientId,
          service.id,
          date,
          slot.start,
          slot.end,
          token,
          status,
          input.source,
          input.complaint ?? null,
          input.referred ? 1 : 0,
          followup ? 1 : 0,
          input.verified ? ts : null,
          ts,
          input.createdBy,
          ts,
          ts,
        )
        .run();
      const appt = await getAppointment(db, id);
      await scheduleAppointmentReminders(db, appt);
      return appt;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Another booking took this token (or the code collided). Reload and retry.
      const fresh = await loadDayPlan(db, service, date, { leadMinutes: input.ignoreLeadTime ? -24 * 60 : undefined });
      const again = fresh.plan.sessions.flatMap((s) => s.slots).find((s) => s.start === slotStart);
      if (again) slot.booked = again.booked;
    }
  }
  throw new ApiError(409, "Could not reserve this slot, please try again");
}

export type AppointmentView = {
  id: string;
  code: string;
  manage_token: string;
  patient_id: string;
  patient_uid: string;
  patient_name: string;
  patient_phone: string;
  patient_age: number | null;
  patient_gender: string | null;
  whatsapp_opt_in: number;
  service_id: string;
  service_code: string;
  service_name_en: string;
  service_name_hi: string;
  service_prep_hi: string;
  service_prep_en: string;
  date: string;
  slot_start: string;
  slot_end: string;
  token_no: number;
  status: string;
  source: string;
  complaint: string | null;
  referred: number;
  is_followup: number;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  doctor_id: string | null;
  /** NULL = general OPD, not tied to one doctor: any doctor with full rights may take it. */
  assigned_doctor_id: string | null;
  doctor_name: string | null;
};

export const APPOINTMENT_SELECT = `
  SELECT a.id, a.code, a.manage_token, a.patient_id, p.uid AS patient_uid, p.name AS patient_name, p.phone AS patient_phone,
         p.age AS patient_age, p.gender AS patient_gender, p.whatsapp_opt_in,
         a.service_id, s.code AS service_code, s.name_en AS service_name_en, s.name_hi AS service_name_hi,
         s.prep_hi AS service_prep_hi, s.prep_en AS service_prep_en,
         a.date, a.slot_start, a.slot_end, a.token_no, a.status, a.source, a.complaint, a.referred, a.is_followup,
         a.verified_at, a.created_at, a.updated_at,
         COALESCE(a.doctor_id, s.doctor_id, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1)) AS doctor_id,
         COALESCE(a.doctor_id, s.doctor_id) AS assigned_doctor_id,
         (SELECT name FROM users WHERE id = COALESCE(a.doctor_id, s.doctor_id, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1))) AS doctor_name
  FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN services s ON s.id = a.service_id`;

export async function getAppointment(db: D1Database, id: string): Promise<AppointmentView> {
  const row = await db.prepare(`${APPOINTMENT_SELECT} WHERE a.id = ?`).bind(id).first<AppointmentView>();
  if (!row) throw new ApiError(404, "Appointment not found");
  return row;
}

export function tokenLabel(appt: Pick<AppointmentView, "service_code" | "token_no">): string {
  return `${appt.service_code}-${String(appt.token_no).padStart(2, "0")}`;
}
