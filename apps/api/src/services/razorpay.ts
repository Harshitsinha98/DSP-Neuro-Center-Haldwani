/**
 * Razorpay Standard Checkout: the server creates an order, the browser opens
 * Razorpay's checkout, and the payment is confirmed either by the signature the
 * browser sends back or by Razorpay's webhook (whichever arrives first).
 *
 * Keys come from Settings → Payments (saved encrypted in the database) and
 * fall back to the worker secrets RAZORPAY_KEY_ID / _KEY_SECRET / _WEBHOOK_SECRET.
 */
import type { Env } from "../env";
import { decryptSecret, encryptSecret, hmacSha256Hex, randomToken, timingSafeEqual } from "../lib/crypto";
import { nowIso } from "../lib/db";

export type RazorpayKeys = { keyId: string; keySecret: string; webhookSecret: string; source: "settings" | "env" | "none" };
type Stored = { keyId: string; keySecret: string; webhookSecret: string; updatedBy?: string; updatedAt?: string };

/**
 * RAZORPAY_MOCK=1 fakes Razorpay for local tests. On a real (https) site it
 * would mark unpaid orders as paid, so there it is refused and logged.
 */
function mockMode(env: Env): boolean {
  if (env.RAZORPAY_MOCK !== "1") return false;
  if ((env.PUBLIC_SITE_URL ?? "").startsWith("https://")) {
    console.error(JSON.stringify({ msg: "razorpay_mock_refused", site: env.PUBLIC_SITE_URL }));
    throw new Error("RAZORPAY_MOCK is set on a live site. Remove it from the worker settings.");
  }
  return true;
}

/** test or live, from the key prefix. */
export const keyMode = (keyId: string) => (keyId.startsWith("rzp_live_") ? "live" : keyId.startsWith("rzp_test_") ? "test" : "unknown");

export async function razorpayKeys(env: Env): Promise<RazorpayKeys> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'razorpay'").first<{ value: string }>();
  if (row && env.TOKEN_ENCRYPTION_KEY) {
    const s = JSON.parse(row.value) as Stored;
    if (s.keyId && s.keySecret) {
      return {
        keyId: s.keyId,
        keySecret: await decryptSecret(s.keySecret, env.TOKEN_ENCRYPTION_KEY),
        webhookSecret: s.webhookSecret ? await decryptSecret(s.webhookSecret, env.TOKEN_ENCRYPTION_KEY) : "",
        source: "settings",
      };
    }
  }
  if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) return { keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET, webhookSecret: env.RAZORPAY_WEBHOOK_SECRET ?? "", source: "env" };
  return { keyId: "", keySecret: "", webhookSecret: "", source: "none" };
}

export const razorpayReady = async (env: Env) => Boolean((await razorpayKeys(env)).keySecret);

/** Save keys from the admin panel. An empty secret keeps the saved one. */
export async function saveRazorpayKeys(env: Env, input: { keyId: string; keySecret?: string; webhookSecret?: string }, userId: string) {
  if (!env.TOKEN_ENCRYPTION_KEY) throw new Error("TOKEN_ENCRYPTION_KEY is not set on the server");
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'razorpay'").first<{ value: string }>();
  const cur = row ? (JSON.parse(row.value) as Stored) : null;
  const next: Stored = {
    keyId: input.keyId,
    keySecret: input.keySecret ? await encryptSecret(input.keySecret, env.TOKEN_ENCRYPTION_KEY) : cur?.keySecret ?? "",
    webhookSecret: input.webhookSecret ? await encryptSecret(input.webhookSecret, env.TOKEN_ENCRYPTION_KEY) : cur?.webhookSecret ?? "",
    updatedBy: userId,
    updatedAt: nowIso(),
  };
  if (!next.keySecret) throw new Error("Enter the Key Secret");
  await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('razorpay', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(JSON.stringify(next), nowIso())
    .run();
}

export async function removeRazorpayKeys(env: Env) {
  await env.DB.prepare("DELETE FROM settings WHERE key = 'razorpay'").run();
}

async function rzp<T>(keys: Pick<RazorpayKeys, "keyId" | "keySecret">, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.razorpay.com/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Basic ${btoa(`${keys.keyId}:${keys.keySecret}`)}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(data?.error?.description ?? `Razorpay responded ${res.status}`);
  return data as T;
}

/** Checks a key pair against Razorpay without creating anything. */
export async function testRazorpayKeys(env: Env, keys?: { keyId: string; keySecret: string }) {
  if (mockMode(env)) return { ok: true, message: "Mock mode (local tests)" };
  const k = keys ?? (await razorpayKeys(env));
  if (!k.keySecret) return { ok: false, message: "No keys saved" };
  try {
    await rzp(k, "orders?count=1");
    return { ok: true, message: `Connected to Razorpay (${keyMode(k.keyId)} mode)` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export async function createOrder(env: Env, amountRupees: number, receipt: string, notes: Record<string, string>) {
  if (mockMode(env)) return { id: `order_mock_${randomToken(9)}`, amount: amountRupees * 100 };
  return rzp<{ id: string; amount: number }>(await razorpayKeys(env), "orders", { amount: amountRupees * 100, currency: "INR", receipt, notes, payment_capture: 1 });
}

const enc = new TextEncoder();
const same = (a: string, b: string) => timingSafeEqual(enc.encode(a), enc.encode(b));

/** Signature Razorpay Checkout returns: HMAC_SHA256(order_id|payment_id, key_secret). */
export async function checkoutSignatureOk(env: Env, orderId: string, paymentId: string, signature: string) {
  const { keySecret } = await razorpayKeys(env);
  if (!keySecret) return false;
  const expected = await hmacSha256Hex(keySecret, enc.encode(`${orderId}|${paymentId}`).buffer as ArrayBuffer);
  return same(expected, signature);
}

export async function webhookSignatureOk(env: Env, raw: ArrayBuffer, signature: string) {
  const { webhookSecret } = await razorpayKeys(env);
  if (!webhookSecret) return false;
  return same(await hmacSha256Hex(webhookSecret, raw), signature);
}

export async function fetchPaymentMethod(env: Env, paymentId: string) {
  if (mockMode(env)) return "upi";
  try {
    return (await rzp<{ method: string }>(await razorpayKeys(env), `payments/${paymentId}`)).method;
  } catch {
    return null;
  }
}

export async function refundPayment(env: Env, paymentId: string, amountRupees: number) {
  if (mockMode(env)) return { id: `rfnd_mock_${randomToken(6)}` };
  return rzp<{ id: string }>(await razorpayKeys(env), `payments/${paymentId}/refund`, { amount: amountRupees * 100, speed: "normal" });
}

// ─── UPI QR for the counter (Razorpay QR Codes API) ───────────────────────
// Needs the QR Codes feature activated on the Razorpay account.

type QrEntity = { id: string; image_url: string; status: string; payments_amount_received: number; payments_count_received: number };

export async function createQr(env: Env, amountRupees: number, description: string, notes: Record<string, string>) {
  if (mockMode(env)) return { id: `qr_mock_${randomToken(9)}`, image_url: "https://placehold.co/300x300?text=Razorpay+QR", status: "active", payments_amount_received: 0, payments_count_received: 0 } as QrEntity;
  return rzp<QrEntity>(await razorpayKeys(env), "payments/qr_codes", {
    type: "upi_qr",
    name: "DSP Neuro Center",
    usage: "single_use",
    fixed_amount: true,
    payment_amount: amountRupees * 100,
    description: description.slice(0, 100),
    close_by: Math.floor(Date.now() / 1000) + 20 * 60,
    notes,
  });
}

/** Paid amount (rupees) and the payment id, or null while unpaid. */
export async function qrPaid(env: Env, qrId: string): Promise<{ amount: number; paymentId: string | null } | null> {
  if (mockMode(env)) return { amount: Number.POSITIVE_INFINITY, paymentId: `pay_mockqr_${qrId.slice(-6)}` };
  const keys = await razorpayKeys(env);
  const q = await rzp<QrEntity>(keys, `payments/qr_codes/${qrId}`);
  if (!q.payments_amount_received) return null;
  const p = await rzp<{ items: { id: string; status: string }[] }>(keys, `payments/qr_codes/${qrId}/payments`).catch(() => ({ items: [] }));
  return { amount: q.payments_amount_received / 100, paymentId: p.items.find((x) => x.status === "captured")?.id ?? p.items[0]?.id ?? null };
}

export async function closeQr(env: Env, qrId: string) {
  if (mockMode(env)) return;
  await rzp(await razorpayKeys(env), `payments/qr_codes/${qrId}/close`, {}).catch(() => {});
}
