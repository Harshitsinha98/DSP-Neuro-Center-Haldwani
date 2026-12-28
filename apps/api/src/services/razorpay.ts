/**
 * Razorpay Standard Checkout: the server creates an order, the browser opens
 * Razorpay's checkout, and the payment is confirmed either by the signature the
 * browser sends back or by Razorpay's webhook (whichever arrives first).
 */
import type { Env } from "../env";
import { hmacSha256Hex, randomToken, timingSafeEqual } from "../lib/crypto";

export const razorpayReady = (env: Env) => Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);

async function rzp<T>(env: Env, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.razorpay.com/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Basic ${btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`)}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(data?.error?.description ?? `Razorpay responded ${res.status}`);
  return data as T;
}

export async function createOrder(env: Env, amountRupees: number, receipt: string, notes: Record<string, string>) {
  if (env.RAZORPAY_MOCK === "1") return { id: `order_mock_${randomToken(9)}`, amount: amountRupees * 100 };
  return rzp<{ id: string; amount: number }>(env, "orders", { amount: amountRupees * 100, currency: "INR", receipt, notes, payment_capture: 1 });
}

const enc = new TextEncoder();
const same = (a: string, b: string) => timingSafeEqual(enc.encode(a), enc.encode(b));

/** Signature Razorpay Checkout returns: HMAC_SHA256(order_id|payment_id, key_secret). */
export async function checkoutSignatureOk(env: Env, orderId: string, paymentId: string, signature: string) {
  if (!env.RAZORPAY_KEY_SECRET) return false;
  const expected = await hmacSha256Hex(env.RAZORPAY_KEY_SECRET, enc.encode(`${orderId}|${paymentId}`).buffer as ArrayBuffer);
  return same(expected, signature);
}

export async function webhookSignatureOk(env: Env, raw: ArrayBuffer, signature: string) {
  if (!env.RAZORPAY_WEBHOOK_SECRET) return false;
  return same(await hmacSha256Hex(env.RAZORPAY_WEBHOOK_SECRET, raw), signature);
}

export async function fetchPaymentMethod(env: Env, paymentId: string) {
  if (env.RAZORPAY_MOCK === "1") return "upi";
  try {
    return (await rzp<{ method: string }>(env, `payments/${paymentId}`)).method;
  } catch {
    return null;
  }
}

export async function refundPayment(env: Env, paymentId: string, amountRupees: number) {
  if (env.RAZORPAY_MOCK === "1") return { id: `rfnd_mock_${randomToken(6)}` };
  return rzp<{ id: string }>(env, `payments/${paymentId}/refund`, { amount: amountRupees * 100, speed: "normal" });
}
