/**
 * Web push subscriptions for staff devices, and error reports from the portal.
 *   GET  /api/push/key          public VAPID key ({enabled:false} when push is not set up)
 *   POST /api/push/subscribe    {endpoint, keys:{p256dh, auth}}
 *   POST /api/push/unsubscribe  {endpoint}
 *   POST /api/client-errors     crash report from the portal's error screen (login optional)
 */
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../env";
import { SESSION_COOKIE } from "../lib/auth";
import { sha256Hex } from "../lib/crypto";
import { hitRateLimit, nowIso } from "../lib/db";
import { ApiError, clientIp, readJson } from "../lib/http";
import { b64uDecode, pushEnabled } from "../services/push";

export const pushRoutes = new Hono<AppEnv>();

const MAX_DEVICES = 8;

pushRoutes.get("/key", (c) => c.json(pushEnabled(c.env) ? { enabled: true, publicKey: c.env.VAPID_PUBLIC_KEY } : { enabled: false }));

const b64key = (bytes: number) =>
  z
    .string()
    .max(200)
    .refine((s) => {
      try {
        return /^[A-Za-z0-9_-]+=*$/.test(s) && b64uDecode(s.replace(/=+$/, "")).length === bytes;
      } catch {
        return false;
      }
    }, "Bad key");

pushRoutes.post("/subscribe", async (c) => {
  if (!pushEnabled(c.env)) return c.json({ enabled: false });
  const body = await readJson(c, z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: b64key(65), auth: b64key(16) }) }));
  const url = new URL(body.endpoint);
  // Only real push services (HTTPS). Plain http to localhost is allowed in local dev for the smoke test.
  const localDev = c.env.DEV_INSECURE_COOKIES === "1" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !localDev) throw new ApiError(422, "Push endpoint must use HTTPS");
  const me = c.get("user");
  const db = c.env.DB;
  // Upsert: the same phone used by another person now belongs to them.
  await db.batch([
    db
      .prepare("INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at")
      .bind(body.endpoint, me.id, body.keys.p256dh, body.keys.auth, nowIso()),
    // Keep the newest few devices per person.
    db
      .prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)")
      .bind(me.id, me.id, MAX_DEVICES),
  ]);
  return c.json({ enabled: true, ok: true });
});

pushRoutes.post("/unsubscribe", async (c) => {
  const body = await readJson(c, z.object({ endpoint: z.string().max(1000) }));
  const res = await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(body.endpoint, c.get("user").id).run();
  return c.json({ ok: true, removed: res.meta.changes });
});

export const clientErrorRoutes = new Hono<AppEnv>();

clientErrorRoutes.post("/", async (c) => {
  if (c.req.header("X-Requested-With") !== "dsp-portal") throw new ApiError(403, "Missing request header");
  const db = c.env.DB;
  if (!(await hitRateLimit(db, `clienterr:${clientIp(c)}`, 20, 15))) return c.json({ ok: false, limited: true }, 429);
  const body = await readJson(
    c,
    z.object({
      message: z.string().max(2000).default(""),
      stack: z.string().max(20000).optional(),
      url: z.string().max(1000).optional(),
      component: z.string().max(4000).optional(),
      release: z.string().max(100).optional(),
    }),
  );
  // Who hit it, if logged in (the report is accepted either way).
  let userId: string | null = null;
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const row = await db.prepare("SELECT user_id FROM sessions WHERE id = ? AND expires_at > ?").bind(await sha256Hex(token), nowIso()).first<{ user_id: string }>();
    userId = row?.user_id ?? null;
  }
  console.error(
    JSON.stringify({
      msg: "client_error",
      userId,
      url: body.url?.slice(0, 300),
      message: body.message.slice(0, 500),
      stack: body.stack?.slice(0, 2000),
      component: body.component?.slice(0, 1000),
      release: body.release,
      ua: (c.req.header("User-Agent") ?? "").slice(0, 200),
    }),
  );
  return c.json({ ok: true });
});
