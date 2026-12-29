/**
 * Web Push for staff phones: a doctor's buzz and new tasks ring even when the
 * portal is in a pocket. Implemented with WebCrypto only (no npm packages):
 *
 *  - VAPID (RFC 8292): an ES256 JWT signed with the clinic's key pair tells
 *    the browser's push service who is sending.
 *  - Message encryption (RFC 8291 with the aes128gcm coding of RFC 8188):
 *    every message is encrypted for that one browser's keys.
 *
 * Keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (scripts/vapid-keys.mjs
 * makes a pair). Without them push is simply off and nothing else changes.
 */
import { effectivePermissions, STAFF_TYPE_DEPARTMENTS, type Department, type Role } from "@dsp/shared";
import type { MiddlewareHandler } from "hono";
import type { AppEnv, Env } from "../env";
import { nowIso } from "../lib/db";

export type PushMessage = { title: string; body: string; url: string; tag?: string; urgent?: boolean };
type Sub = { endpoint: string; user_id: string; p256dh: string; auth: string };

const enc = new TextEncoder();

export function b64uEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64uDecode(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

export function pushEnabled(env: Env): boolean {
  return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
}

/** `Authorization` header value for one push service (the JWT audience is its origin). */
export async function vapidAuth(env: Env, endpoint: string): Promise<string> {
  const pub = b64uDecode(env.VAPID_PUBLIC_KEY!);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY must be a base64url uncompressed P-256 public key");
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: b64uEncode(pub.slice(1, 33)), y: b64uEncode(pub.slice(33, 65)), d: env.VAPID_PRIVATE_KEY, ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const header = b64uEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64uEncode(
    enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT || env.PORTAL_URL })),
  );
  // WebCrypto gives the raw r||s signature, which is exactly the JWS ES256 form.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64uEncode(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

/** Encrypts `payload` for one browser subscription (RFC 8291, single aes128gcm record). */
export async function encryptPayload(p256dh: string, authSecret: string, payload: Uint8Array): Promise<Uint8Array> {
  const uaPublic = b64uDecode(p256dh);
  const auth = b64uDecode(authSecret);
  const local = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", local.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  // workers-types calls the field `$public`; the runtime (WebCrypto spec) wants `public`.
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, local.privateKey, 256));
  // HKDF with SHA-256; every output here is ≤ 32 bytes, so one HMAC round per expand.
  const prkKey = await hmac(auth, shared);
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, enc.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02 marks the last (only) record; no extra padding.
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const head = new Uint8Array(16 + 4 + 1 + asPublic.length);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, 4096);
  head[20] = asPublic.length;
  head.set(asPublic, 21);
  return concat(head, ct);
}

/** Sends one message; returns the push service's HTTP status (0 on a network error). */
export async function sendPush(env: Env, sub: Pick<Sub, "endpoint" | "p256dh" | "auth">, msg: PushMessage): Promise<number> {
  const json = JSON.stringify({ title: msg.title.slice(0, 120), body: msg.body.slice(0, 400), url: msg.url, tag: msg.tag, urgent: Boolean(msg.urgent) });
  const body = await encryptPayload(sub.p256dh, sub.auth, enc.encode(json));
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidAuth(env, sub.endpoint),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        // A buzz is useless after a couple of minutes; a task can wait an hour.
        TTL: msg.urgent ? "120" : "3600",
        Urgency: msg.urgent ? "high" : "normal",
        ...(msg.tag ? { Topic: msg.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) } : {}),
      },
      body,
    });
    return res.status;
  } catch {
    return 0;
  }
}

/** Sends to every device of each user; drops subscriptions the push service says are gone. */
export async function pushToUsers(env: Env, messages: Map<string, PushMessage>): Promise<{ sent: number; removed: number }> {
  if (!pushEnabled(env) || !messages.size) return { sent: 0, removed: 0 };
  const ids = [...messages.keys()];
  const { results } = await env.DB.prepare(`SELECT endpoint, user_id, p256dh, auth FROM push_subscriptions WHERE user_id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<Sub>();
  let sent = 0;
  const gone: string[] = [];
  await Promise.all(
    results.map(async (s) => {
      const status = await sendPush(env, s, messages.get(s.user_id)!).catch(() => 0);
      if (status === 404 || status === 410) gone.push(s.endpoint);
      else if (status >= 200 && status < 300) sent++;
      else console.error(JSON.stringify({ msg: "push_failed", status, host: new URL(s.endpoint).host }));
    }),
  );
  if (gone.length) await env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint IN (${gone.map(() => "?").join(",")})`).bind(...gone).run();
  return { sent, removed: gone.length };
}

type Recipient = { id: string; isDoctor: boolean; deps: Department[] };

/** Users with at least one push subscription, with their departments worked out like /api/live does. */
async function subscribedUsers(db: D1Database): Promise<Recipient[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.role, u.staff_type, u.permissions, u.departments, (SELECT 1 FROM doctor_profiles d WHERE d.user_id = u.id) AS is_doctor
       FROM users u WHERE u.active = 1 AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = u.id)`,
    )
    .all<{ id: string; role: Role; staff_type: string | null; permissions: string; departments: string; is_doctor: number | null }>();
  return results.map((u) => {
    const list = JSON.parse(u.departments || "[]") as Department[];
    let deps = u.role !== "staff" ? list : list.length ? list : (STAFF_TYPE_DEPARTMENTS[u.staff_type ?? ""] ?? []);
    const perms = effectivePermissions(u.role, JSON.parse(u.permissions || "[]"));
    if (perms.includes("frontdesk.manage") && u.role !== "doctor" && !deps.includes("reception")) deps = [...deps, "reception"];
    return { id: u.id, isDoctor: u.role === "doctor" || Boolean(u.is_doctor), deps };
  });
}

type NewWork =
  | { type: "task"; id: string; kind: string; department: string; title: string; assigned_to: string | null; patient: string; from_name: string }
  | { type: "buzz"; id: string; kind: null; department: string; title: string; assigned_to: null; patient: null; from_name: string };

/** Buzzes and new tasks written by `userId` since `since`, pushed to the people who should act on them. */
export async function pushNewWork(env: Env, userId: string, since: string) {
  const db = env.DB;
  // One query; EXISTS stops it early when nobody has turned on alerts.
  const { results } = await db
    .prepare(
      `SELECT 'task' AS type, t.id, t.kind, t.department, t.title, t.assigned_to, p.name AS patient, u.name AS from_name
         FROM tasks t JOIN patients p ON p.id = t.patient_id LEFT JOIN users u ON u.id = ?1
        WHERE EXISTS (SELECT 1 FROM push_subscriptions) AND t.updated_at >= ?2 AND t.status = 'pending' AND t.kind != 'note' AND t.started_at IS NULL
          AND ((t.created_at >= ?2 AND t.created_by = ?1) OR (t.kind = 'pharmacy' AND t.created_at < ?2 AND t.done_at IS NULL))
       UNION ALL
       SELECT 'buzz', b.id, NULL, b.target, b.message, NULL, NULL, u.name
         FROM buzzes b JOIN users u ON u.id = b.from_user
        WHERE EXISTS (SELECT 1 FROM push_subscriptions) AND b.from_user = ?1 AND b.created_at >= ?2 AND b.acked_at IS NULL`,
    )
    .bind(userId, since)
    .all<NewWork>();
  if (!results.length) return { sent: 0, removed: 0 };
  const users = await subscribedUsers(db);
  const perUser = new Map<string, NewWork[]>();
  const add = (uid: string, w: NewWork) => uid !== userId && perUser.set(uid, [...(perUser.get(uid) ?? []), w]);
  for (const w of results) {
    if (w.type === "buzz") {
      // Doctors make the calls; they don't get the reception buzzer (same rule as /api/live).
      for (const u of users) if (!u.isDoctor && u.deps.includes(w.department as Department)) add(u.id, w);
    } else if (w.assigned_to) add(w.assigned_to, w);
    else for (const u of users) if (u.deps.includes(w.department as Department)) add(u.id, w);
  }
  const messages = new Map<string, PushMessage>();
  for (const [uid, list] of perUser) {
    const buzz = list.find((w) => w.type === "buzz");
    if (buzz) {
      messages.set(uid, { title: `${buzz.from_name} is calling you`, body: buzz.title, url: buzz.department === "reception" ? "/desk" : "/tasks", tag: "buzz", urgent: true });
      continue;
    }
    const consult = list.every((w) => w.kind === "consult");
    const patients = [...new Set(list.map((w) => w.patient))].join(", ");
    messages.set(uid, {
      title: list.length === 1 ? `New task: ${list[0]!.title}` : `${list.length} new tasks`,
      body: `${patients}${list[0]!.from_name ? ` · from ${list[0]!.from_name}` : ""}`,
      url: consult ? "/doctor" : "/tasks",
      tag: "task",
    });
  }
  return pushToUsers(env, messages);
}

/**
 * After any staff write, push what it created (buzzes, new tasks). One
 * middleware instead of a call at each of the dozen places that insert tasks,
 * so a new route that creates tasks rings phones without extra code.
 * Runs in the background (waitUntil) and never changes the response.
 */
export const pushAfterWrite: MiddlewareHandler<AppEnv> = async (c, next) => {
  const since = nowIso();
  await next();
  if (c.req.method !== "POST" || c.res.status >= 300 || !pushEnabled(c.env)) return;
  const user = c.get("user");
  if (!user) return;
  try {
    c.executionCtx.waitUntil(pushNewWork(c.env, user.id, since).catch((err) => console.error(JSON.stringify({ msg: "push_new_work_failed", error: String(err) }))));
  } catch {
    // No execution context (unit tests): skip.
  }
};
