export const APPOINTMENT_STATUSES = [
  "booked", // created online, phone not yet verified on WhatsApp
  "confirmed",
  "arrived",
  "in_consultation",
  "completed",
  "cancelled",
  "no_show",
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/** Statuses that still occupy a seat in a slot. */
export const SEAT_HOLDING: AppointmentStatus[] = ["booked", "confirmed", "arrived", "in_consultation", "completed"];

/** Allowed manual transitions in the staff portal. */
export const STATUS_FLOW: Record<AppointmentStatus, AppointmentStatus[]> = {
  booked: ["confirmed", "arrived", "cancelled", "no_show"],
  confirmed: ["arrived", "cancelled", "no_show"],
  arrived: ["in_consultation", "completed", "cancelled"],
  in_consultation: ["completed"],
  completed: [],
  cancelled: ["booked"],
  no_show: ["arrived"],
};

export const STATUS_LABELS: Record<AppointmentStatus, { en: string; hi: string }> = {
  booked: { en: "Booked", hi: "बुक" },
  confirmed: { en: "Confirmed", hi: "कन्फर्म" },
  arrived: { en: "Arrived", hi: "पहुँच गए" },
  in_consultation: { en: "With doctor", hi: "डॉक्टर के पास" },
  completed: { en: "Completed", hi: "पूरा" },
  cancelled: { en: "Cancelled", hi: "रद्द" },
  no_show: { en: "No-show", hi: "नहीं आए" },
};

export const BOOKING_SOURCES = ["online", "phone", "walk_in"] as const;
export type BookingSource = (typeof BOOKING_SOURCES)[number];

export const GENDERS = ["male", "female", "other"] as const;
export type Gender = (typeof GENDERS)[number];

export const SERVICE_CATEGORIES = ["consultation", "diagnostics", "therapy", "daycare", "surgery"] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

/**
 * Normalise an Indian mobile number to 12 digits with country code
 * ("919876543210"). Returns null when the input is not a valid mobile.
 */
export function normalizeIndianMobile(input: string): string | null {
  let digits = String(input || "").replace(/\D/g, "");
  if (digits.length === 13 && digits.startsWith("091")) digits = digits.slice(1);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 10) digits = `91${digits}`;
  if (!/^91[6-9]\d{9}$/.test(digits)) return null;
  return digits;
}

export function displayMobile(normalized: string): string {
  const local = normalized.replace(/^91/, "");
  return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
}

/** Human-friendly booking code without look-alike characters (0/O, 1/I). */
export function bookingCode(random: Uint8Array): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++) out += alphabet[random[i]! % alphabet.length];
  return out;
}
