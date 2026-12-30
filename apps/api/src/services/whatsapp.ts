/**
 * WhatsApp Cloud API client. The clinic's WABA is onboarded through the
 * CodeSkate Meta app (Tech Provider) with Embedded Signup; the resulting
 * business token is stored AES-GCM encrypted in settings.whatsapp.
 */
import type { Env } from "../env";
import { decryptSecret } from "../lib/crypto";
import { getSetting } from "../lib/db";

export class GraphError extends Error {
  constructor(
    message: string,
    public status: number,
    public metaCode?: number,
  ) {
    super(message);
  }
}

export async function graph<T = any>(
  env: Env,
  path: string,
  opts: { method?: string; token: string; body?: unknown; query?: Record<string, string> },
): Promise<T> {
  const url = new URL(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: { Authorization: `Bearer ${opts.token}`, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || data?.error) {
    const e = data?.error ?? {};
    const detail = e.error_user_msg || e.error_data?.details || e.message || `Meta responded ${res.status}`;
    throw new GraphError(detail, res.status, e.code);
  }
  return data as T;
}

export async function exchangeCode(env: Env, code: string): Promise<string> {
  if (!env.META_APP_ID || !env.META_APP_SECRET) throw new GraphError("Meta app is not configured on the server", 503);
  const url = new URL(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/oauth/access_token`);
  url.searchParams.set("client_id", env.META_APP_ID);
  url.searchParams.set("client_secret", env.META_APP_SECRET);
  url.searchParams.set("code", code);
  const res = await fetch(url);
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data.access_token) throw new GraphError(data?.error?.message ?? "Could not exchange the Meta code", res.status);
  return data.access_token as string;
}

export type ActiveWhatsApp = { token: string; phoneNumberId: string; wabaId: string; displayPhone: string; language: string };

export async function activeWhatsApp(env: Env): Promise<ActiveWhatsApp | null> {
  const s = await getSetting(env.DB, "whatsapp");
  if (!s.connected || !s.tokenEncrypted || !s.phoneNumberId || !s.wabaId || !env.TOKEN_ENCRYPTION_KEY) return null;
  return {
    token: await decryptSecret(s.tokenEncrypted, env.TOKEN_ENCRYPTION_KEY),
    phoneNumberId: s.phoneNumberId,
    wabaId: s.wabaId,
    displayPhone: s.displayPhone ?? "",
    language: s.templateLanguage ?? "hi",
  };
}

/** Meta rejects template parameters that contain newlines, tabs or 4+ spaces. */
function cleanParam(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 900) || "-";
}

export async function sendTemplate(wa: ActiveWhatsApp, env: Env, to: string, name: string, params: string[]) {
  const data = await graph<{ messages?: { id: string }[] }>(env, `${wa.phoneNumberId}/messages`, {
    token: wa.token,
    body: {
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name,
        language: { code: wa.language },
        components: params.length ? [{ type: "body", parameters: params.map((text) => ({ type: "text", text: cleanParam(text) })) }] : [],
      },
    },
  });
  return data.messages?.[0]?.id ?? null;
}

/** Free-form text; only allowed within 24 hours of the patient's last message. */
export async function sendText(wa: ActiveWhatsApp, env: Env, to: string, body: string) {
  const data = await graph<{ messages?: { id: string }[] }>(env, `${wa.phoneNumberId}/messages`, {
    token: wa.token,
    body: { messaging_product: "whatsapp", to, type: "text", text: { body, preview_url: false } },
  });
  return data.messages?.[0]?.id ?? null;
}

/**
 * Utility templates the clinic needs. The portal can submit these to Meta
 * for approval in one click (Settings → WhatsApp → Create templates).
 * Parameter order must match `templateParams` in notifications.ts.
 */
export const TEMPLATES = {
  // v2: two short variables each, no free text. The first versions (dsp_booking_confirmed,
  // dsp_reminder_tomorrow, dsp_reminder_today) had 4–6 variables in a short text and were rejected.
  booking_confirmation: {
    name: "dsp_booking_confirmed_v2",
    body:
      "आपकी DSP Neuro Center, हल्द्वानी में बुकिंग कन्फर्म हो गई है।\n\nतारीख और समय: {{1}}\nटोकन नंबर: {{2}}\n\nकृपया समय से 10 मिनट पहले क्लिनिक पहुँचें और पुरानी रिपोर्ट साथ लाएँ।",
    example: ["सोमवार, 12 जनवरी, सुबह 10:30", "OPD-07"],
  },
  reminder_day_before: {
    name: "dsp_reminder_tomorrow_v2",
    body:
      "याद दिलाने के लिए: कल DSP Neuro Center, हल्द्वानी में आपकी बुकिंग है।\n\nसमय: {{1}}\nटोकन नंबर: {{2}}\n\nपुरानी रिपोर्ट और दवाइयों की पर्ची साथ लाएँ। समय बदलना हो तो क्लिनिक पर कॉल करें।",
    example: ["सुबह 10:30", "OPD-07"],
  },
  reminder_same_day: {
    name: "dsp_reminder_today_v2",
    body:
      "आज DSP Neuro Center, हल्द्वानी में आपकी बुकिंग है।\n\nसमय: {{1}}\nटोकन नंबर: {{2}}\n\nकृपया समय पर क्लिनिक पहुँचें। धन्यवाद।",
    example: ["शाम 4:15", "OPD-02"],
  },
  prescription_ready: {
    name: "dsp_prescription_ready",
    body:
      "DSP Neuro Center, हल्द्वानी से आपका पर्चा (प्रिस्क्रिप्शन) तैयार है।\n\nतारीख: {{1}}\nपर्चा देखने और डाउनलोड करने के लिए: {{2}}\n\nदवा डॉक्टर के बताए अनुसार ही लें। कोई सवाल हो तो क्लिनिक पर कॉल करें।",
    example: ["सोमवार, 12 जनवरी", "https://dspneurocenter.com/rx?id=rx_abc&t=xyz"],
  },
  turn_soon: {
    name: "dsp_turn_soon",
    body:
      "DSP Neuro Center, हल्द्वानी में आपकी बारी जल्द आने वाली है।\n\nआपका टोकन नंबर: {{1}}\nआपसे पहले बाकी मरीज़: {{2}}\n\nकृपया क्लिनिक पहुँचकर रिसेप्शन पर अपना टोकन बताएँ। धन्यवाद।",
    example: ["OPD-07", "2"],
  },
  booking_cancelled: {
    name: "dsp_booking_cancelled",
    body:
      "DSP Neuro Center, हल्द्वानी में आपकी बुकिंग रद्द कर दी गई है।\n\nतारीख और समय: {{1}}\nटोकन नंबर: {{2}}\n\nनया समय चाहिए तो वेबसाइट से दोबारा बुक करें या क्लिनिक पर कॉल करें। धन्यवाद।",
    example: ["सोमवार, 12 जनवरी, सुबह 10:30", "OPD-07"],
  },
  booking_rescheduled: {
    name: "dsp_booking_rescheduled",
    body:
      "DSP Neuro Center, हल्द्वानी में आपकी बुकिंग का समय बदल दिया गया है।\n\nनई तारीख और समय: {{1}}\nनया टोकन नंबर: {{2}}\n\nकृपया नए समय से 10 मिनट पहले क्लिनिक पहुँचें। धन्यवाद।",
    example: ["मंगलवार, 13 जनवरी, शाम 4:15", "OPD-03"],
  },
  followup_due: {
    name: "dsp_followup_due",
    body:
      "नमस्ते {{1}}, डॉ. दीपक सिंह पँवार ने {{2}} को आपका फ़ॉलो-अप रखा है। अपनी सुविधा का समय यहाँ से बुक करें: {{3}}\n\nपिछली बार की रिपोर्ट और दवाइयाँ साथ लाएँ।",
    example: ["रमेश", "सोमवार, 12 जनवरी", "https://dspneurocenter.com/book"],
  },
  followup_missed: {
    name: "dsp_followup_missed",
    body:
      "नमस्ते {{1}}, आपका फ़ॉलो-अप {{2}} को था। अगर अभी तक नहीं दिखाया है तो यहाँ से समय बुक करें: {{3}}\n\nकोई परेशानी हो तो क्लिनिक पर कॉल करें: {{4}}। धन्यवाद।",
    example: ["रमेश", "सोमवार, 12 जनवरी", "https://dspneurocenter.com/book", "+91 70555 95111"],
  },
  validity_ending: {
    name: "dsp_followup_validity",
    body:
      "नमस्ते {{1}}, आपकी पिछली OPD जाँच की फ़ॉलो-अप वैधता {{2}} तक है। ज़रूरत हो तो समय यहाँ से बुक करें: {{3}} धन्यवाद।",
    example: ["रमेश", "सोमवार, 12 जनवरी", "https://dspneurocenter.com/book"],
  },
} as const;

export type NotificationKind = keyof typeof TEMPLATES;

/** Authentication template for patient login codes. Meta fixes the wording for this category. */
export const OTP_TEMPLATE = { name: "dsp_login_otp", language: "en_US" } as const;

export async function sendOtp(wa: ActiveWhatsApp, env: Env, to: string, code: string) {
  const data = await graph<{ messages?: { id: string }[] }>(env, `${wa.phoneNumberId}/messages`, {
    token: wa.token,
    body: {
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: OTP_TEMPLATE.name,
        language: { code: OTP_TEMPLATE.language },
        components: [
          { type: "body", parameters: [{ type: "text", text: code }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
        ],
      },
    },
  });
  return data.messages?.[0]?.id ?? null;
}

/** Every template this system uses, for the portal's template list. */
export function templateCatalog() {
  return [
    ...Object.entries(TEMPLATES).map(([kind, t]) => ({ name: t.name, kind, category: "UTILITY", body: t.body as string })),
    { name: OTP_TEMPLATE.name, kind: "login_otp", category: "AUTHENTICATION", body: "<code> is your verification code. For your security, do not share this code." },
  ];
}

/** Submit templates to Meta. `names` limits which ones; by default only those Meta doesn't have yet. */
export async function createTemplates(wa: ActiveWhatsApp, env: Env, names?: string[]) {
  const existing = new Set((await listTemplates(wa, env)).map((t) => t.name));
  const wanted = (name: string) => (names ? names.includes(name) : !existing.has(name));
  const results: { name: string; ok: boolean; detail: string }[] = [];
  for (const t of Object.values(TEMPLATES)) {
    if (!wanted(t.name)) continue;
    try {
      const r = await graph<{ id: string; status: string }>(env, `${wa.wabaId}/message_templates`, {
        token: wa.token,
        body: {
          name: t.name,
          language: wa.language,
          category: "UTILITY",
          components: [
            { type: "BODY", text: t.body, example: { body_text: [t.example] } },
            { type: "FOOTER", text: "DSP Neuro Center, Haldwani" },
          ],
        },
      });
      results.push({ name: t.name, ok: true, detail: r.status });
    } catch (err) {
      results.push({ name: t.name, ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  if (!wanted(OTP_TEMPLATE.name)) return results;
  try {
    const r = await graph<{ id: string; status: string }>(env, `${wa.wabaId}/message_templates`, {
      token: wa.token,
      body: {
        name: OTP_TEMPLATE.name,
        language: OTP_TEMPLATE.language,
        category: "AUTHENTICATION",
        components: [
          { type: "BODY", add_security_recommendation: true },
          { type: "FOOTER", code_expiration_minutes: 10 },
          { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy code" }] },
        ],
      },
    });
    results.push({ name: OTP_TEMPLATE.name, ok: true, detail: r.status });
  } catch (err) {
    results.push({ name: OTP_TEMPLATE.name, ok: false, detail: err instanceof Error ? err.message : String(err) });
  }
  return results;
}

export async function deleteTemplate(wa: ActiveWhatsApp, env: Env, name: string) {
  await graph(env, `${wa.wabaId}/message_templates`, { token: wa.token, method: "DELETE", query: { name } });
}

export async function listTemplates(wa: ActiveWhatsApp, env: Env) {
  const data = await graph<{ data: { name: string; status: string; language: string; category: string; rejected_reason?: string; previous_category?: string }[] }>(
    env,
    `${wa.wabaId}/message_templates`,
    { token: wa.token, query: { fields: "name,status,language,category,previous_category,rejected_reason", limit: "100" } },
  );
  return data.data.filter((t) => t.name.startsWith("dsp_"));
}
