import { formatDateLong, formatTimeFor, normalizeIndianMobile } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { requirePermission } from "../lib/auth";
import { encryptSecret, hmacSha256Hex, timingSafeEqual } from "../lib/crypto";
import { auditStmt, getSetting, hitRateLimit, nowIso, putSettingStmt } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { APPOINTMENT_SELECT, tokenLabel, type AppointmentView } from "../services/booking";
import { activeWhatsApp, createTemplates, deleteTemplate, exchangeCode, graph, listTemplates, sendText, templateCatalog } from "../services/whatsapp";

// ─── Portal: connect the clinic's WhatsApp through Embedded Signup ─────────

export const whatsappAdminRoutes = new Hono<AppEnv>();

whatsappAdminRoutes.get("/", requirePermission("settings.manage"), async (c) => {
  const s = await getSetting(c.env.DB, "whatsapp");
  const { tokenEncrypted: _t, ...safe } = s;
  const { results: recent } = await c.env.DB.prepare(
    "SELECT kind, status, COUNT(*) AS n FROM notifications WHERE created_at > ? GROUP BY kind, status",
  )
    .bind(new Date(Date.now() - 30 * 86_400_000).toISOString())
    .all();
  const cron = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'cron'").first<{ value: string }>();
  return c.json({
    cronLastRun: cron ? (JSON.parse(cron.value).lastRun as string) : null,
    whatsapp: safe,
    embeddedSignup: c.env.META_APP_ID && c.env.META_ES_CONFIG_ID ? { appId: c.env.META_APP_ID, configId: c.env.META_ES_CONFIG_ID, graphVersion: c.env.META_GRAPH_VERSION } : null,
    last30Days: recent,
  });
});

whatsappAdminRoutes.post("/connect", requirePermission("settings.whatsapp"), async (c) => {
  const body = await readJson(
    c,
    z.object({
      code: z.string().min(10),
      wabaId: z.string().regex(/^\d{5,30}$/),
      phoneNumberId: z.string().regex(/^\d{5,30}$/).optional(),
      onboardingType: z.enum(["cloud_api", "business_app"]).default("cloud_api"),
      pin: z.string().regex(/^\d{6}$/).optional(),
    }),
  );
  if (!c.env.TOKEN_ENCRYPTION_KEY || !c.env.WHATSAPP_VERIFY_TOKEN) throw new ApiError(503, "Server secrets for WhatsApp are not set");
  const token = await exchangeCode(c.env, body.code);

  let phoneNumberId = body.phoneNumberId;
  if (!phoneNumberId) {
    const list = await graph<{ data: { id: string }[] }>(c.env, `${body.wabaId}/phone_numbers`, { token });
    phoneNumberId = list.data[0]?.id;
    if (!phoneNumberId) throw new ApiError(422, "No phone number found on this WhatsApp account");
  }
  // Coexistence numbers (WhatsApp Business app) are registered by Meta during signup.
  if (body.onboardingType === "cloud_api") {
    if (!body.pin) throw new ApiError(422, "Enter a 6-digit PIN for two-step verification");
    await graph(c.env, `${phoneNumberId}/register`, { token, body: { messaging_product: "whatsapp", pin: body.pin } });
  }
  // The CodeSkate app's default webhook points at the CodeSkate backend.
  // Override it for this WABA only, so the clinic's messages reach this API.
  const callback = new URL("/api/whatsapp/webhook", c.env.PUBLIC_SITE_URL).toString();
  await graph(c.env, `${body.wabaId}/subscribed_apps`, {
    token,
    body: { override_callback_uri: callback, verify_token: c.env.WHATSAPP_VERIFY_TOKEN },
  });
  const phone = await graph<{ display_phone_number: string; verified_name: string }>(c.env, phoneNumberId, {
    token,
    query: { fields: "display_phone_number,verified_name" },
  });

  const me = c.get("user");
  const value = {
    connected: true,
    wabaId: body.wabaId,
    phoneNumberId,
    displayPhone: phone.display_phone_number,
    verifiedName: phone.verified_name,
    tokenEncrypted: await encryptSecret(token, c.env.TOKEN_ENCRYPTION_KEY),
    onboardingType: body.onboardingType,
    connectedAt: nowIso(),
    connectedBy: me.id,
    templateLanguage: "hi",
  };
  await c.env.DB.batch([
    putSettingStmt(c.env.DB, "whatsapp", value, me.id),
    auditStmt(c.env.DB, me.id, "connect", "whatsapp", body.wabaId, { phoneNumberId, displayPhone: phone.display_phone_number }),
  ]);
  return c.json({ ok: true, displayPhone: phone.display_phone_number, verifiedName: phone.verified_name });
});

whatsappAdminRoutes.post("/disconnect", requirePermission("settings.whatsapp"), async (c) => {
  const me = c.get("user");
  await c.env.DB.batch([putSettingStmt(c.env.DB, "whatsapp", { connected: false }, me.id), auditStmt(c.env.DB, me.id, "disconnect", "whatsapp", null)]);
  return c.json({ ok: true });
});

whatsappAdminRoutes.get("/templates", requirePermission("settings.manage"), async (c) => {
  const wa = await activeWhatsApp(c.env);
  if (!wa) throw new ApiError(409, "Connect WhatsApp first");
  return c.json({ templates: await listTemplates(wa, c.env), catalog: templateCatalog() });
});

whatsappAdminRoutes.post("/templates", requirePermission("settings.whatsapp"), async (c) => {
  const wa = await activeWhatsApp(c.env);
  if (!wa) throw new ApiError(409, "Connect WhatsApp first");
  const body = await readJson(c, z.object({ names: z.array(z.string().regex(/^dsp_[a-z0-9_]+$/)).max(20).optional() }));
  return c.json({ results: await createTemplates(wa, c.env, body.names) });
});

whatsappAdminRoutes.delete("/templates/:name", requirePermission("settings.whatsapp"), async (c) => {
  const wa = await activeWhatsApp(c.env);
  if (!wa) throw new ApiError(409, "Connect WhatsApp first");
  const name = c.req.param("name");
  if (!/^dsp_[a-z0-9_]+$/.test(name)) throw new ApiError(422, "Unknown template");
  await deleteTemplate(wa, c.env, name);
  await auditStmt(c.env.DB, c.get("user").id, "delete_template", "whatsapp", name).run();
  return c.json({ ok: true });
});

whatsappAdminRoutes.get("/log", requirePermission("settings.manage"), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT n.id, n.kind, n.status, n.scheduled_at, n.sent_at, n.attempts, n.last_error, p.name AS patient_name, p.uid AS patient_uid
     FROM notifications n JOIN patients p ON p.id = n.patient_id ORDER BY n.scheduled_at DESC LIMIT 100`,
  ).all();
  return c.json({ log: results });
});

// ─── Public webhook (Meta → this API) ──────────────────────────────────────

export const whatsappWebhook = new Hono<AppEnv>();

whatsappWebhook.get("/", (c) => {
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token") ?? "";
  const challenge = c.req.query("hub.challenge") ?? "";
  const expected = c.env.WHATSAPP_VERIFY_TOKEN ?? "";
  const enc = new TextEncoder();
  if (mode === "subscribe" && expected && timingSafeEqual(enc.encode(token), enc.encode(expected))) return c.text(challenge);
  return c.text("Forbidden", 403);
});

const CODE_RE = /(?:कोड|code|ID)\s*[:：-]?\s*([A-HJ-NP-Z2-9]{6})\b/i;

async function handleVerification(env: Env, from: string, text: string) {
  const match = CODE_RE.exec(text) ?? /\b([A-HJ-NP-Z2-9]{6})\b/.exec(text.toUpperCase());
  if (!match) return "no_code";
  const code = match[1]!.toUpperCase();
  const db = env.DB;
  const appt = await db.prepare(`${APPOINTMENT_SELECT} WHERE a.code = ?`).bind(code).first<AppointmentView>();
  const wa = await activeWhatsApp(env);
  if (!wa) return "not_connected";
  // Unknown code and someone else's booking get the same reply, so the bot can't be used to
  // find out which codes exist or whose number a booking is on.
  const sender = normalizeIndianMobile(from);
  if (!appt || !sender || sender !== appt.patient_phone) {
    // One reply per sender per hour is enough; don't let a stranger make the clinic's number chatty.
    if (await hitRateLimit(db, `wa:reply:${from}`, 1, 60)) {
      await sendText(wa, env, from, "इस नंबर से इस ID की कोई बुकिंग नहीं मिली। कृपया उसी नंबर से मैसेज भेजें जिससे बुकिंग की थी, या क्लिनिक पर कॉल करें।\nWe couldn't find a booking with this ID for this number. Please message from the number you booked with, or call the clinic.");
    }
    return appt ? "phone_mismatch" : "unknown_code";
  }
  const ts = nowIso();
  if (appt.status === "booked") {
    await db.batch([
      db.prepare("UPDATE appointments SET status = 'confirmed', verified_at = ?, status_changed_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, ts, appt.id),
      db.prepare("UPDATE patients SET whatsapp_opt_in = 1, whatsapp_opt_in_at = COALESCE(whatsapp_opt_in_at, ?) WHERE id = ?").bind(ts, appt.patient_id),
      auditStmt(db, null, "verify_whatsapp", "appointment", appt.id),
    ]);
  } else if (appt.status !== "confirmed") {
    await sendText(wa, env, from, `बुकिंग ${code} की स्थिति: ${appt.status}. मदद के लिए क्लिनिक पर कॉल करें।`);
    return "not_active";
  }
  // The patient just messaged us, so this free-form reply is inside the free 24h window.
  const lines = [
    `✅ ${appt.patient_name}, आपकी बुकिंग कन्फर्म हो गई है।`,
    "",
    `सेवा: ${appt.service_name_hi}`,
    `तारीख: ${formatDateLong(appt.date, "hi")}`,
    `समय: ${formatTimeFor(appt.slot_start, "hi")}`,
    `टोकन: ${tokenLabel(appt)}`,
    `बुकिंग ID: ${appt.code}`,
  ];
  if (appt.service_prep_hi) lines.push("", `तैयारी: ${appt.service_prep_hi}`);
  lines.push(
    "",
    "बुकिंग देखने, समय बदलने या रद्द करने के लिए:",
    `${env.PUBLIC_SITE_URL}/booking?code=${appt.code}&t=${appt.manage_token}`,
    "",
    "कृपया 10 मिनट पहले पहुँचें। एक दिन पहले हम आपको याद दिला देंगे।",
    "— DSP Neuro Center, हल्द्वानी",
  );
  await sendText(wa, env, from, lines.join("\n"));
  return "verified";
}

whatsappWebhook.post("/", async (c) => {
  const raw = await c.req.arrayBuffer();
  const secret = c.env.META_APP_SECRET;
  const signature = c.req.header("X-Hub-Signature-256") ?? "";
  if (!secret) return c.text("Not configured", 503);
  const expected = `sha256=${await hmacSha256Hex(secret, raw)}`;
  const enc = new TextEncoder();
  if (!timingSafeEqual(enc.encode(signature), enc.encode(expected))) return c.text("Bad signature", 401);

  const payload = JSON.parse(new TextDecoder().decode(raw)) as any;
  const db = c.env.DB;
  const work: Promise<unknown>[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      for (const msg of value.messages ?? []) {
        const text: string = msg.text?.body ?? msg.button?.text ?? msg.interactive?.button_reply?.title ?? "";
        const inserted = await db
          .prepare("INSERT OR IGNORE INTO whatsapp_inbound (id, phone, body, received_at) VALUES (?, ?, ?, ?)")
          .bind(String(msg.id), String(msg.from), text.slice(0, 1000), nowIso())
          .run();
        if (!inserted.meta.changes) continue; // Meta retries deliveries; handle each message once.
        work.push(
          handleVerification(c.env, String(msg.from), text)
            .then((r) => db.prepare("UPDATE whatsapp_inbound SET handled = ? WHERE id = ?").bind(r, String(msg.id)).run())
            .catch((err) => db.prepare("UPDATE whatsapp_inbound SET handled = ? WHERE id = ?").bind(`error: ${String(err).slice(0, 200)}`, String(msg.id)).run()),
        );
      }
      for (const st of value.statuses ?? []) {
        if (st.status === "failed") {
          const reason = st.errors?.[0]?.title ?? "delivery failed";
          work.push(db.prepare("UPDATE notifications SET status = 'failed', last_error = ? WHERE provider_id = ?").bind(`Meta: ${reason}`, String(st.id)).run());
        } else if (st.status === "delivered" || st.status === "read") {
          // Delivery of the booking confirmation proves the number is on WhatsApp: confirm the booking.
          const ts = nowIso();
          work.push(
            db.batch([
              db.prepare("UPDATE notifications SET status = 'sent', last_error = ? WHERE provider_id = ?").bind(st.status, String(st.id)),
              db
                .prepare(
                  `UPDATE appointments SET status = 'confirmed', verified_at = COALESCE(verified_at, ?), status_changed_at = ?, updated_at = ?
                   WHERE status = 'booked' AND id = (SELECT appointment_id FROM notifications WHERE provider_id = ? AND kind = 'booking_confirmation')`,
                )
                .bind(ts, ts, ts, String(st.id)),
            ]),
          );
        }
      }
    }
  }
  // Reply to Meta fast; finish the work in the background.
  c.executionCtx.waitUntil(Promise.allSettled(work));
  return c.text("ok");
});
