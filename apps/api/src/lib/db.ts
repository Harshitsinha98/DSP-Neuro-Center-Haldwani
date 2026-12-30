import {
  DEFAULT_SCHEDULE,
  DEFAULT_SLOT_RULES,
  type SlotRules,
  type WeeklySchedule,
} from "@dsp/shared";

export const nowIso = () => new Date().toISOString();

export type ClinicSettings = {
  nameEn: string;
  nameHi: string;
  addressEn: string;
  addressHi: string;
  appointmentPhone: string;
  doctorPhone: string;
  showDoctorPhone: boolean;
  whatsappPhone: string;
  mapsUrl: string;
  googleRating: number | null;
  googleReviewCount: number | null;
};

export type DisplaySettings = { showFees: boolean; onlinePayment?: boolean };

export type ReminderSettings = {
  dayBeforeEnabled: boolean;
  dayBeforeAt: string;
  sameDayEnabled: boolean;
  sameDayHoursBefore: number;
  followupEnabled: boolean;
  followupDaysBefore: number;
  followupMissedEnabled: boolean;
  followupMissedAfterDays: number;
  validityDays: number;
  validityReminderEnabled: boolean;
  turnSoonEnabled?: boolean;
  turnSoonAhead?: number;
};

export type WhatsAppSettings = {
  connected: boolean;
  wabaId?: string;
  phoneNumberId?: string;
  displayPhone?: string;
  verifiedName?: string;
  tokenEncrypted?: string;
  onboardingType?: "cloud_api" | "business_app";
  connectedAt?: string;
  connectedBy?: string;
  templateLanguage?: string;
};

type SettingsMap = {
  clinic: ClinicSettings;
  schedule: WeeklySchedule;
  slot_rules: SlotRules;
  display: DisplaySettings;
  reminders: ReminderSettings;
  whatsapp: WhatsAppSettings;
  rx_pad: Record<string, unknown>;
  lotus: Record<string, unknown>;
  payments: PaymentSettings;
  billing: BillingRules;
};

/** Counter payments. Lotus / Daksh have their own bank accounts; empty = use the clinic's UPI. */
export type PaymentSettings = { upiId: string; upiName: string; razorpayQr: boolean; lotusUpiId?: string; lotusUpiName?: string; dakshUpiId?: string; dakshUpiName?: string };

/** Money rules the admin sets in Settings → Billing rules. */
export type BillingRules = { discountCapPct: number; pharmacyDiscountCapPct: number; requireUtr: boolean; returnDays: number };
export const DEFAULT_BILLING_RULES: BillingRules = { discountCapPct: 10, pharmacyDiscountCapPct: 20, requireUtr: true, returnDays: 7 };

const DEFAULTS: { [K in keyof SettingsMap]?: SettingsMap[K] } = {
  schedule: DEFAULT_SCHEDULE,
  slot_rules: DEFAULT_SLOT_RULES,
  display: { showFees: false },
  whatsapp: { connected: false },
  payments: { upiId: "", upiName: "DSP Neuro Center", razorpayQr: false },
  billing: DEFAULT_BILLING_RULES,
};

export async function getSetting<K extends keyof SettingsMap>(db: D1Database, key: K): Promise<SettingsMap[K]> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  if (row) return JSON.parse(row.value) as SettingsMap[K];
  const fallback = DEFAULTS[key];
  if (fallback === undefined) throw new Error(`Missing setting: ${key}`);
  return fallback as SettingsMap[K];
}

/** Billing rules with defaults filled in for keys saved before they existed. */
export async function getBillingRules(db: D1Database): Promise<BillingRules> {
  return { ...DEFAULT_BILLING_RULES, ...(await getSetting(db, "billing")) };
}

export async function getSettings<K extends keyof SettingsMap>(db: D1Database, keys: K[]): Promise<Pick<SettingsMap, K>> {
  const placeholders = keys.map(() => "?").join(",");
  const { results } = await db
    .prepare(`SELECT key, value FROM settings WHERE key IN (${placeholders})`)
    .bind(...keys)
    .all<{ key: K; value: string }>();
  const out = {} as Pick<SettingsMap, K>;
  for (const key of keys) {
    const row = results.find((r) => r.key === key);
    if (row) out[key] = JSON.parse(row.value);
    else if (DEFAULTS[key] !== undefined) out[key] = DEFAULTS[key] as SettingsMap[K];
    else throw new Error(`Missing setting: ${key}`);
  }
  return out;
}

export function putSettingStmt(db: D1Database, key: keyof SettingsMap, value: unknown, userId: string | null) {
  return db
    .prepare(
      "INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
    )
    .bind(key, JSON.stringify(value), userId, nowIso());
}

export function auditStmt(
  db: D1Database,
  userId: string | null,
  action: string,
  entity: string,
  entityId: string | null,
  detail?: unknown,
) {
  return db
    .prepare("INSERT INTO audit_log (at, user_id, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(nowIso(), userId, action, entity, entityId, detail === undefined ? null : JSON.stringify(detail));
}

export type ServiceRow = {
  id: string;
  slug: string;
  code: string;
  category: string;
  name_en: string;
  name_hi: string;
  summary_en: string;
  summary_hi: string;
  prep_en: string;
  prep_hi: string;
  duration_min: number;
  fee: number | null;
  show_fee: number;
  bookable_online: number;
  slot_minutes: number | null;
  patients_per_slot: number | null;
  active: number;
  sort_order: number;
};

export function rulesForService(base: SlotRules, service: Pick<ServiceRow, "slot_minutes" | "patients_per_slot">): SlotRules {
  return {
    ...base,
    slotMinutes: service.slot_minutes ?? base.slotMinutes,
    patientsPerSlot: service.patients_per_slot ?? base.patientsPerSlot,
  };
}

/**
 * Rate limit using a fixed window counter stored in D1. Returns true if allowed.
 * One statement counts the hit (starting a new window when the old one is
 * over), so parallel requests can't all slip under the limit.
 */
export async function hitRateLimit(db: D1Database, key: string, limit: number, windowMinutes: number): Promise<boolean> {
  const now = Date.now();
  const windowStart = new Date(now - windowMinutes * 60_000).toISOString();
  const row = await db
    .prepare(
      `INSERT INTO login_attempts (key, count, window_start) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN login_attempts.window_start < ? THEN 1 ELSE login_attempts.count + 1 END,
         window_start = CASE WHEN login_attempts.window_start < ? THEN excluded.window_start ELSE login_attempts.window_start END
       RETURNING count`,
    )
    .bind(key, new Date(now).toISOString(), windowStart, windowStart)
    .first<{ count: number }>();
  return (row?.count ?? 1) <= limit;
}

export async function clearRateLimit(db: D1Database, key: string) {
  await db.prepare("DELETE FROM login_attempts WHERE key = ?").bind(key).run();
}
