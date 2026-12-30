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

/**
 * Error from the public API or the network. `status` is 0 when no answer came
 * back; then `code` is "offline" (no internet / DNS / connection reset) or
 * "timeout" (no answer within REQUEST_TIMEOUT_MS). `message` is the server's
 * own text (English); show patients `friendlyError(err, lang)` instead.
 */
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
    this.name = "ApiError";
  }
}

/** Slow 2G/3G in the hills: wait this long before telling the patient to try again. */
export const REQUEST_TIMEOUT_MS = 15_000;

function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  // Older phone browsers (Safari < 16, old Android WebView) lack AbortSignal.timeout.
  if (typeof AbortController === "undefined") return undefined;
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), ms);
  return ctl.signal;
}

/**
 * fetch wrapper for /api/public/*. Never throws anything but ApiError, so the
 * islands can always turn a failure into a friendly message.
 */
export async function publicRequest<T>(path: string, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  let res: Response;
  let data: { error?: string; code?: string } & Record<string, unknown>;
  try {
    res = await fetch(`/api/public${path}`, {
      credentials: "same-origin",
      ...init,
      signal: init?.signal ?? timeoutSignal(timeoutMs),
      headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    });
    // A proxy or Cloudflare error page can be HTML; treat it as an empty body.
    data = await res.json().catch(() => ({}));
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    // We are the only ones aborting, so an AbortError is our timeout too.
    if (name === "TimeoutError" || name === "AbortError") throw new ApiError("Request timed out", 0, "timeout");
    throw new ApiError(err instanceof Error ? err.message : "Network error", 0, "offline");
  }
  if (!res.ok) throw new ApiError(typeof data.error === "string" ? data.error : `HTTP ${res.status}`, res.status, typeof data.code === "string" ? data.code : undefined);
  return data as T;
}

const request = publicRequest;

type Lang = "hi" | "en";
export type ErrorKind =
  | "offline"
  | "timeout"
  | "validation"
  | "slot_full"
  | "duplicate"
  | "rate_limit"
  | "captcha"
  | "auth"
  | "not_found"
  | "expired"
  | "conflict"
  | "server";

export type FriendlyError = {
  kind: ErrorKind;
  status: number;
  /** Short, plain message in the page language. */
  message: string;
  /** The server's own text, for reading out to reception on the phone. Null when it adds nothing. */
  detail: string | null;
  /** Trying the same thing again may work (network, timeout, server trouble). */
  retry: boolean;
};

type Msg = { hi: string; en: string };
const M = {
  offline: { hi: "इंटरनेट नहीं है, दोबारा कोशिश करें।", en: "No internet connection. Please try again." },
  timeout: { hi: "इंटरनेट बहुत धीमा है, जवाब नहीं आया। दोबारा कोशिश करें।", en: "The connection is too slow and there was no answer. Please try again." },
  validation: { hi: "कुछ जानकारी सही नहीं भरी है। जाँचकर दोबारा भरें।", en: "Some details are not filled in correctly. Please check and try again." },
  slot_full: { hi: "यह समय अभी-अभी भर गया। कृपया दूसरा समय चुनें।", en: "That time just filled up. Please choose another." },
  rate_limit: { hi: "बहुत बार कोशिश हो गई। लगभग 1 घंटे बाद कोशिश करें या क्लिनिक पर कॉल करें।", en: "Too many attempts. Please try again in about an hour, or call the clinic." },
  captcha: { hi: "सुरक्षा जाँच पूरी नहीं हुई। “सुरक्षा जाँच” वाला बॉक्स पूरा होने दें, फिर से दबाएँ।", en: "The security check did not finish. Let the security check box complete, then press again." },
  auth: { hi: "आपका लॉग-इन ख़त्म हो गया। दोबारा लॉग-इन करें।", en: "You have been logged out. Please log in again." },
  not_found: { hi: "यह जानकारी नहीं मिली। लिंक पूरा खोलें या क्लिनिक पर कॉल करें।", en: "We couldn't find this. Open the full link, or call the clinic." },
  expired: { hi: "यह लिंक पुराना हो गया है (180 दिन)। My bookings में मोबाइल नंबर से खोलें।", en: "This link has expired (180 days). Open it from My bookings with your mobile number." },
  conflict: { hi: "यह काम अभी नहीं हो पाया। पेज दोबारा खोलकर देखें या क्लिनिक पर कॉल करें।", en: "This could not be done right now. Reload the page, or call the clinic." },
  server: { hi: "सर्वर में दिक्कत है। थोड़ी देर बाद दोबारा कोशिश करें या क्लिनिक पर कॉल करें।", en: "Something went wrong on our side. Please try again in a little while, or call the clinic." },
} satisfies Record<Exclude<ErrorKind, "duplicate">, Msg>;

/**
 * Server texts we know, in plain Hindi/English. Matched against the English
 * message the API sends; anything unknown falls back to the status-based text.
 */
const KNOWN: { re: RegExp; kind: ErrorKind; msg: (m: RegExpMatchArray) => Msg; retry?: boolean }[] = [
  {
    re: /already have a booking on this day \(ID ([A-Z0-9]+)\)/i,
    kind: "duplicate",
    msg: (m) => ({
      hi: `इस दिन इसी नाम से आपकी बुकिंग पहले से है (बुकिंग ID ${m[1]})। उसे “मेरी बुकिंग” में देखें।`,
      en: `You already have a booking on this day (booking ID ${m[1]}). See it under “My bookings”.`,
    }),
  },
  { re: /slot just filled|slot_full/i, kind: "slot_full", msg: () => M.slot_full },
  { re: /time has passed/i, kind: "conflict", msg: () => ({ hi: "यह समय निकल चुका है। आगे का कोई समय चुनें।", en: "This time has passed. Please pick a later time." }) },
  { re: /clinic (is )?closed/i, kind: "conflict", msg: () => ({ hi: "इस दिन क्लिनिक बंद है। दूसरा दिन चुनें।", en: "The clinic is closed on this day. Please pick another day." }) },
  { re: /on leave/i, kind: "conflict", msg: () => ({ hi: "इस दिन डॉक्टर छुट्टी पर हैं। दूसरा दिन चुनें।", en: "The doctor is on leave that day. Please pick another day." }) },
  { re: /outside the booking window/i, kind: "validation", msg: () => ({ hi: "इतनी आगे की तारीख़ अभी बुक नहीं हो सकती। पास की तारीख़ चुनें।", en: "That date can't be booked yet. Please pick an earlier date." }) },
  { re: /booked at the clinic only/i, kind: "conflict", msg: () => ({ hi: "यह सेवा केवल क्लिनिक पर बुक होती है। कृपया कॉल करें।", en: "This service is booked at the clinic only. Please call." }) },
  { re: /not in the clinic schedule/i, kind: "conflict", msg: () => ({ hi: "यह समय अब क्लिनिक के समय में नहीं है। दूसरा समय चुनें।", en: "This time is no longer in the clinic schedule. Please pick another." }) },
  { re: /could not reserve this slot/i, kind: "conflict", msg: () => ({ hi: "समय पक्का नहीं हो पाया। दोबारा कोशिश करें।", en: "Could not reserve this time. Please try again." }), retry: true },
  { re: /can no longer be (cancelled|changed) online/i, kind: "conflict", msg: () => ({ hi: "यह बुकिंग अब ऑनलाइन बदली या रद्द नहीं हो सकती। क्लिनिक पर कॉल करें।", en: "This booking can no longer be changed online. Please call the clinic." }) },
  { re: /several bookings today/i, kind: "rate_limit", msg: () => ({ hi: "इस नंबर से आज कई बुकिंग हो चुकी हैं। और बुकिंग के लिए क्लिनिक पर कॉल करें।", en: "This number already has several bookings today. Please call the clinic for more." }) },
  { re: /too many wrong codes/i, kind: "rate_limit", msg: () => ({ hi: "कई बार गलत कोड डला। नया कोड मँगाएँ।", en: "Too many wrong codes. Please request a new code." }) },
  { re: /wrong code/i, kind: "auth", msg: () => ({ hi: "कोड गलत है। WhatsApp पर आया कोड जाँचकर दोबारा डालें।", en: "Wrong code. Check the code on WhatsApp and try again." }) },
  { re: /code has expired/i, kind: "auth", msg: () => ({ hi: "कोड की समय-सीमा ख़त्म हो गई। नया कोड मँगाएँ।", en: "This code has expired. Please request a new one." }) },
  { re: /no booking matches/i, kind: "not_found", msg: () => ({ hi: "इस बुकिंग ID और मोबाइल नंबर से कोई बुकिंग नहीं मिली। दोनों जाँच लें।", en: "No booking matches this ID and mobile number. Please check both." }) },
  { re: /already paid/i, kind: "conflict", msg: () => ({ hi: "फ़ीस पहले ही जमा हो चुकी है। पेज दोबारा खोलें।", en: "The fee is already paid. Please reload the page." }) },
  { re: /online payment is not available/i, kind: "conflict", msg: () => ({ hi: "इस बुकिंग के लिए ऑनलाइन पेमेंट नहीं है। फ़ीस क्लिनिक पर दें।", en: "Online payment isn't available for this booking. Please pay at the clinic." }) },
  { re: /^phone:/i, kind: "validation", msg: () => ({ hi: "10 अंकों का सही मोबाइल नंबर लिखें।", en: "Enter a valid 10 digit mobile number." }) },
  { re: /^name:/i, kind: "validation", msg: () => ({ hi: "मरीज़ का नाम ठीक से लिखें (कम से कम 2 अक्षर)।", en: "Enter the patient's name (at least 2 letters)." }) },
  { re: /^age:/i, kind: "validation", msg: () => ({ hi: "उम्र सही लिखें (0 से 120)।", en: "Enter a valid age (0 to 120)." }) },
  { re: /turnstile|captcha|security check|bot check/i, kind: "captcha", msg: () => M.captcha, retry: true },
];

const CAPTCHA_CODES = new Set(["turnstile", "captcha", "turnstile_failed", "bot"]);

function kindForStatus(status: number, code?: string): ErrorKind {
  if (code === "offline" || code === "timeout") return code;
  if (code === "slot_full") return "slot_full";
  if (code === "duplicate") return "duplicate";
  if (code && CAPTCHA_CODES.has(code)) return "captcha";
  if (status === 410 || code === "expired") return "expired";
  if (status === 429) return "rate_limit";
  if (status === 400 || status === 422 || code === "validation") return "validation";
  if (status === 401) return "auth";
  if (status === 404) return "not_found";
  if (status >= 500) return "server";
  return "conflict";
}

/** Turn any thrown value into a message a patient can act on, in the page language. */
export function friendlyError(err: unknown, lang: Lang): FriendlyError {
  if (!(err instanceof ApiError)) {
    // Not from the API (e.g. a script failed to load): treat like a network hiccup.
    return { kind: "offline", status: 0, message: M.offline[lang], detail: err instanceof Error ? err.message : null, retry: true };
  }
  const raw = err.message;
  const serverText = err.status > 0 && raw && !/^HTTP \d+$/.test(raw) ? raw : null;
  let kind = kindForStatus(err.status, err.code);
  let msg: Msg | null = null;
  let retry: boolean | undefined;
  // Status-level meaning wins for these; the text only refines the others.
  if (kind !== "offline" && kind !== "timeout" && kind !== "expired" && kind !== "server" && serverText) {
    for (const k of KNOWN) {
      const m = serverText.match(k.re);
      if (m) {
        kind = k.kind;
        msg = k.msg(m);
        retry = k.retry;
        break;
      }
    }
  }
  if (!msg) msg = kind === "duplicate" ? M.conflict : M[kind];
  const message = msg[lang];
  return {
    kind,
    status: err.status,
    message,
    // Keep the original text (and status) so reception can tell what happened.
    detail: serverText && serverText !== message ? `${serverText} (${err.status})` : err.status >= 500 ? `HTTP ${err.status}` : null,
    retry: retry ?? (kind === "offline" || kind === "timeout" || kind === "server"),
  };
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
