/**
 * Collecting money at the counter by QR, for the visit bill (reception) and
 * pharmacy bills.
 *
 * - upi_own: the clinic's own UPI ID as a QR with the exact amount (no fee,
 *   money goes straight to the clinic's bank). Staff confirm when it arrives,
 *   optionally noting the UTR.
 * - razorpay_qr: a one-time Razorpay UPI QR for the exact amount. Confirmed
 *   automatically by Razorpay (webhook or the screen checking every few
 *   seconds). Razorpay's fee applies.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can } from "../lib/auth";
import { newId } from "../lib/crypto";
import { auditStmt, getSetting, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { closeQr, createQr, qrPaid, razorpayReady } from "../services/razorpay";

export const collectRoutes = new Hono<AppEnv>();

type Collect = { id: string; purpose: string; ref_id: string | null; amount: number; method: string; provider_id: string | null; image_url: string | null; status: string; utr: string | null; payment_id: string | null; created_at: string; paid_at: string | null };

function allowed(c: Parameters<typeof can>[0], purpose: string) {
  if (purpose === "visit" ? !can(c, "frontdesk.manage") : !can(c, "pharmacy.manage")) throw new ApiError(403, "Not allowed");
}

/** upi://pay link with the amount filled in. Any UPI app reads it from the QR. */
export function upiLink(upiId: string, name: string, amount: number, note: string) {
  const p = new URLSearchParams({ pa: upiId, pn: name, am: amount.toFixed(2), cu: "INR", tn: note.slice(0, 50) });
  return `upi://pay?${p.toString().replace(/\+/g, "%20")}`;
}

const view = (q: Collect, upiUrl?: string) => ({ id: q.id, method: q.method, amount: q.amount, status: q.status, imageUrl: q.image_url, upiUrl: upiUrl ?? null, utr: q.utr, paymentId: q.payment_id, paidAt: q.paid_at });

/** What the counter can offer, for showing the buttons. */
collectRoutes.get("/options", async (c) => {
  const s = await getSetting(c.env.DB, "payments");
  return c.json({ upiOwn: Boolean(s.upiId), upiId: s.upiId || null, razorpayQr: Boolean(s.razorpayQr) && (await razorpayReady(c.env)) });
});

collectRoutes.post("/", async (c) => {
  const body = await readJson(c, z.object({ purpose: z.enum(["visit", "pharmacy"]), refId: z.string().max(60).optional(), amount: z.number().int().min(1).max(500_000), method: z.enum(["upi_own", "razorpay_qr"]), note: z.string().max(60).default("") }));
  allowed(c, body.purpose);
  const db = c.env.DB;
  const s = await getSetting(db, "payments");
  const id = newId("col");
  const ts = nowIso();
  if (body.method === "upi_own") {
    if (!s.upiId) throw new ApiError(422, "Add the clinic's UPI ID in Settings → Payments first");
    await db.prepare("INSERT INTO collect_requests (id, purpose, ref_id, amount, method, created_by, created_at) VALUES (?, ?, ?, ?, 'upi_own', ?, ?)").bind(id, body.purpose, body.refId ?? null, body.amount, c.get("user").id, ts).run();
    const q = (await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(id).first<Collect>())!;
    return c.json(view(q, upiLink(s.upiId, s.upiName || "DSP Neuro Center", body.amount, body.note || "DSP Neuro Center")), 201);
  }
  if (!s.razorpayQr || !(await razorpayReady(c.env))) throw new ApiError(422, "Razorpay QR is not turned on in Settings → Payments");
  let qr;
  try {
    qr = await createQr(c.env, body.amount, body.note || "DSP Neuro Center", { purpose: body.purpose, ref: body.refId ?? "", collect: id });
  } catch (err) {
    throw new ApiError(502, `Razorpay: ${err instanceof Error ? err.message : String(err)}`);
  }
  await db
    .prepare("INSERT INTO collect_requests (id, purpose, ref_id, amount, method, provider_id, image_url, created_by, created_at) VALUES (?, ?, ?, ?, 'razorpay_qr', ?, ?, ?, ?)")
    .bind(id, body.purpose, body.refId ?? null, body.amount, qr.id, qr.image_url, c.get("user").id, ts)
    .run();
  const q = (await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(id).first<Collect>())!;
  return c.json(view(q), 201);
});

export async function markCollectPaid(db: D1Database, providerId: string, paymentId: string | null) {
  await db.prepare("UPDATE collect_requests SET status = 'paid', payment_id = COALESCE(payment_id, ?), paid_at = COALESCE(paid_at, ?) WHERE provider_id = ? AND status = 'open'").bind(paymentId, nowIso(), providerId).run();
}

/** The counter screen asks every few seconds. Razorpay QRs are checked with Razorpay. */
collectRoutes.get("/:id", async (c) => {
  const db = c.env.DB;
  let q = await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(c.req.param("id")).first<Collect>();
  if (!q) throw new ApiError(404, "Payment request not found");
  allowed(c, q.purpose);
  if (q.method === "razorpay_qr" && q.status === "open" && q.provider_id) {
    const paid = await qrPaid(c.env, q.provider_id).catch(() => null);
    if (paid && paid.amount >= q.amount) {
      await markCollectPaid(db, q.provider_id, paid.paymentId);
      q = (await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(q.id).first<Collect>())!;
    }
  }
  return c.json(view(q));
});

/** Own-UPI QR: staff confirm the money came in (soundbox / bank app). */
collectRoutes.post("/:id/confirm", async (c) => {
  const body = await readJson(c, z.object({ utr: z.string().trim().max(30).optional() }));
  const db = c.env.DB;
  const q = await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(c.req.param("id")).first<Collect>();
  if (!q) throw new ApiError(404, "Payment request not found");
  allowed(c, q.purpose);
  if (q.method !== "upi_own") throw new ApiError(409, "Razorpay confirms this payment by itself");
  if (q.status !== "open") throw new ApiError(409, `Already ${q.status}`);
  await db.batch([
    db.prepare("UPDATE collect_requests SET status = 'paid', utr = ?, paid_at = ? WHERE id = ? AND status = 'open'").bind(body.utr || null, nowIso(), q.id),
    auditStmt(db, c.get("user").id, "upi_received", "payment", q.id, { amount: q.amount, utr: body.utr }),
  ]);
  return c.json({ ok: true });
});

collectRoutes.post("/:id/cancel", async (c) => {
  const db = c.env.DB;
  const q = await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(c.req.param("id")).first<Collect>();
  if (!q) throw new ApiError(404, "Payment request not found");
  allowed(c, q.purpose);
  if (q.status !== "open") return c.json({ ok: true, status: q.status });
  if (q.provider_id) await closeQr(c.env, q.provider_id);
  await db.prepare("UPDATE collect_requests SET status = 'cancelled' WHERE id = ? AND status = 'open'").bind(q.id).run();
  return c.json({ ok: true });
});

/** A paid, unused QR payment for this purpose and amount. Marks it used. */
export async function useCollect(db: D1Database, id: string, purpose: string, refId: string | null, amount: number) {
  const q = await db.prepare("SELECT * FROM collect_requests WHERE id = ? AND purpose = ?").bind(id, purpose).first<Collect>();
  if (!q || q.status !== "paid") throw new ApiError(409, "The QR payment is not confirmed yet");
  if (refId && q.ref_id && q.ref_id !== refId) throw new ApiError(409, "This QR payment is for another visit");
  if (q.amount !== amount) throw new ApiError(409, `QR payment was ₹${q.amount}, bill is ₹${amount}`);
  return { stmt: db.prepare("UPDATE collect_requests SET status = 'used' WHERE id = ? AND status = 'paid'").bind(id), ref: [q.method === "razorpay_qr" ? "Razorpay QR" : "UPI QR", q.payment_id ?? q.utr].filter(Boolean).join(" · ") };
}
