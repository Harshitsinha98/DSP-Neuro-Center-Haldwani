import type { Permission, Role } from "@dsp/shared";

export type Env = {
  DB: D1Database;
  FILES: R2Bucket;
  PUBLIC_SITE_URL: string;
  PORTAL_URL: string;
  META_GRAPH_VERSION: string;
  TOKEN_ENCRYPTION_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_ES_CONFIG_ID?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  /** Local tests only: create orders without calling Razorpay. Refused when PUBLIC_SITE_URL is https. */
  RAZORPAY_MOCK?: string;
  /** Cloudflare Turnstile secret. When set, online booking needs a Turnstile token from the website. */
  TURNSTILE_SECRET?: string;
  /** Set to "1" in .dev.vars to allow non-HTTPS cookies on localhost. */
  DEV_INSECURE_COOKIES?: string;
  /** Web push to staff phones (scripts/vapid-keys.mjs makes a pair). Unset: push is off. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** "mailto:…" or "https://…" contact for push services; defaults to PORTAL_URL. */
  VAPID_SUBJECT?: string;
  /** Bearer token for the nightly backup job (/api/backup/*). Unset: those routes answer 404. */
  BACKUP_TOKEN?: string;
};

export type AuthUser = {
  id: string;
  name: string;
  phone: string | null;
  username: string;
  role: Role;
  staffType: string | null;
  permissions: Permission[];
  mustChangePassword: boolean;
  /** Has a doctor profile: own queue and letterhead. The IT admin is not a doctor. */
  isDoctor: boolean;
};

export type AppEnv = {
  Bindings: Env;
  Variables: { user: AuthUser; sessionId: string };
};
