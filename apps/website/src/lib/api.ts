import type { WeeklySchedule } from "@dsp/shared";

export type PublicService = {
  id: string;
  slug: string;
  code: string;
  category: string;
  nameEn: string;
  nameHi: string;
  summaryEn: string;
  summaryHi: string;
  prepEn: string;
  prepHi: string;
  durationMin: number;
  bookableOnline: boolean;
  fee: number | null;
};

export type PublicConfig = {
  clinic: {
    nameEn: string;
    nameHi: string;
    addressEn: string;
    addressHi: string;
    appointmentPhone: string;
    doctorPhone: string | null;
    whatsappPhone: string;
    mapsUrl: string;
    googleRating: number | null;
    googleReviewCount: number | null;
  };
  schedule: WeeklySchedule;
  bookingWindowDays: number;
  closures: { date: string; reason: string }[];
  whatsappVerification: { phone: string } | null;
  onlinePayment: { keyId: string } | null;
  services: PublicService[];
};

export type DayInfo = { date: string; open: boolean; closedReason: string | null; free: number };
export type SlotInfo = { start: string; end: string; available: number };
export type SessionSlots = { id: string; labelEn: string; labelHi: string; start: string; end: string; slots: SlotInfo[] };

export type Booking = {
  code: string;
  status: string;
  verified: boolean;
  serviceId: string;
  serviceNameEn: string;
  serviceNameHi: string;
  prepEn: string;
  prepHi: string;
  date: string;
  slotStart: string;
  slotEnd: string;
  token: string;
  patientName: string;
  phoneLast4: string;
  /** Online OPD fee: `due` is the amount payable now (null when not offered). */
  payment: { paid: number; due: number | null; refundDue?: number } | null;
};

export type PayOrder = { keyId: string; orderId: string; amount: number; description: string; prefill: { name: string; contact: string } };

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/public${path}`, {
    ...init,
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? "Network error", res.status, data.code);
  return data as T;
}

let configPromise: Promise<PublicConfig> | null = null;
/** Shared across islands on the same page so the config is fetched once. */
export function getConfig() {
  configPromise ??= request<PublicConfig>("/config").catch((err) => {
    configPromise = null;
    throw err;
  });
  return configPromise;
}

export const api = {
  days: (service: string) => request<{ days: DayInfo[] }>(`/services/${service}/days`),
  slots: (service: string, date: string) =>
    request<{ date: string; open: boolean; closedReason: string | null; sessions: SessionSlots[] }>(`/services/${service}/slots?date=${date}`),
  book: (body: unknown) =>
    request<{ booking: Booking; manageUrl: string; verify: { whatsappUrl: string } | null; autoConfirm?: boolean }>("/bookings", { method: "POST", body: JSON.stringify(body) }),
  booking: (code: string, t: string) =>
    request<{ booking: Booking; verify: { whatsappUrl: string } | null }>(`/bookings/${encodeURIComponent(code)}?t=${encodeURIComponent(t)}`),
  cancel: (code: string, t: string) => request<{ booking: Booking }>(`/bookings/${encodeURIComponent(code)}/cancel`, { method: "POST", body: JSON.stringify({ t }) }),
  payOrder: (code: string, t: string) => request<PayOrder>(`/bookings/${encodeURIComponent(code)}/pay`, { method: "POST", body: JSON.stringify({ t }) }),
  payVerify: (code: string, t: string, r: { orderId: string; paymentId: string; signature: string }) =>
    request<{ booking: Booking }>(`/bookings/${encodeURIComponent(code)}/pay/verify`, { method: "POST", body: JSON.stringify({ t, ...r }) }),
  reschedule: (code: string, t: string, date: string, slot: string) =>
    request<{ booking: Booking }>(`/bookings/${encodeURIComponent(code)}/reschedule`, { method: "POST", body: JSON.stringify({ t, date, slot }) }),
};
