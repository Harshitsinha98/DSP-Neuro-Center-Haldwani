import type { Permission, Role } from "@dsp/shared";

export type User = {
  id: string;
  name: string;
  phone: string | null;
  username: string;
  role: Role;
  staffType: string | null;
  permissions: Permission[];
  mustChangePassword: boolean;
  isDoctor?: boolean;
  /** When this login ends (ISO); older APIs don't send it. */
  expiresAt?: string;
};

export type Appointment = {
  id: string;
  code: string;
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
  date: string;
  slot_start: string;
  slot_end: string;
  token_no: number;
  token: string;
  status: string;
  source: string;
  complaint: string | null;
  referred: number;
  is_followup: number;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  doctor_id?: string | null;
  assigned_doctor_id?: string | null;
  doctor_name?: string | null;
};

export type Service = {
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
  doctor_id: string | null;
};

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

type Listener = (e: ApiError) => void;
const authListeners = new Set<Listener>();
export const onAuthError = (fn: Listener) => {
  authListeners.add(fn);
  return () => authListeners.delete(fn);
};

/**
 * While someone is logged in, a 401 (session expired mid-work) asks them to
 * log in again over the page instead of throwing them out; the request is
 * retried once they have. The auth provider sets this; null = no user.
 */
let reauth: (() => Promise<boolean>) | null = null;
let pending: Promise<boolean> | null = null;
export const setReauth = (fn: (() => Promise<boolean>) | null) => {
  reauth = fn;
};
function waitForLogin(): Promise<boolean> {
  if (!reauth) return Promise.resolve(false);
  // Many requests can fail at once (polls, saves): one dialog for all of them.
  pending ??= reauth().finally(() => {
    pending = null;
  });
  return pending;
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}, retried = false): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...rest,
    headers: {
      "X-Requested-With": "dsp-portal",
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...rest.headers,
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data.code);
    if (res.status === 401 && !retried && !path.startsWith("/auth/") && reauth) {
      if (await waitForLogin()) return api<T>(path, init, true);
    }
    if (res.status === 401 || err.code === "must_change_password") authListeners.forEach((fn) => fn(err));
    throw err;
  }
  return data as T;
}

export const get = <T = any>(path: string) => api<T>(path);
export const post = <T = any>(path: string, json?: unknown) => api<T>(path, { method: "POST", json: json ?? {} });
export const put = <T = any>(path: string, json: unknown) => api<T>(path, { method: "PUT", json });
export const patch = <T = any>(path: string, json: unknown) => api<T>(path, { method: "PATCH", json });
export const del = <T = any>(path: string) => api<T>(path, { method: "DELETE" });
