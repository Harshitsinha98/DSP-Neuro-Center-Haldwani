/**
 * Collecting money at the counter by QR, for the visit bill (reception) and
 * pharmacy bills.
 *
 * - upi_own: a UPI ID as a QR with the exact amount (no fee, money goes
 *   straight to the bank). Visit bills use the clinic's (DSP's) UPI ID;
 *   pharmacy bills use Daksh Medical Store's UPI ID when it is set. Staff
 *   confirm when it arrives and note the UTR.
 * - razorpay_qr: a one-time Razorpay UPI QR for the exact amount (DSP's
 *   Razorpay account). Confirmed automatically by Razorpay (webhook or the
 *   screen checking every few seconds). Razorpay's fee applies.
 *
 * Statuses: open → paid → used (by a bill). open → cancelled. A payment that
 * arrives after the QR was cancelled is "paid_orphan"; the admin can refund it
 * (refunded) or reception can still use it for that visit's bill.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can } from "../lib/auth";
import { newId } from "../lib/crypto";
import { auditStmt, getBillingRules, getSetting, nowIso, type PaymentSettings } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { closeQr, createQr, qrPaid, razorpayReady, refundPayment } from "../services/razorpay";

export const collectRoutes = new Hono<AppEnv>();

type Collect = { id: string; purpose: string; ref_id: string | null; amount: number; method: string; provider_id: string | null; image_url: string | null; status: string; utr: string | null; payment_id: string | null; created_at: string; paid_at: string | null; firm: string; refund_id: string | null; used_by: string | null };
type Firm = "dsp" | "lotus" | "daksh";

function allowed(c: Parameters<typeof can>[0], purpose: string) {
  if (purpose === "visit" ? !can(c, "frontdesk.manage") : !can(c, "pharmacy.manage")) throw new ApiError(403, "Not allowed");
}

/** upi://pay link with the amount filled in. Any UPI app reads it from the QR. */
export function upiLink(upiId: string, name: string, amount: number, note: string) {
  const p = new URLSearchParams({ pa: upiId, pn: name, am: amount.toFixed(2), cu: "INR", tn: note.slice(0, 50) });
  return `upi://pay?${p.toString().replace(/\+/g, "%20")}`;
}

/**
 * Whose bank account a counter UPI QR pays into. The visit bill is DSP's
 * (it collects for Lotus and Daksh too); a pharmacy bill goes to Daksh
 * Medical Store's own UPI ID when one is saved, else to the clinic's.
 */
export function payeeFor(s: PaymentSettings, purpose: string): { firm: Firm; upiId: string; name: string } {
  if (purpose === "pharmacy" && s.dakshUpiId) return { firm: "daksh", upiId: s.dakshUpiId, name: s.dakshUpiName || "Daksh Medical Store" };
  return { firm: "dsp", upiId: s.upiId, name: s.upiName || "DSP Neuro Center" };
}

const view = (q: Collect, extra: { upiUrl?: string; payee?: string } = {}) => ({
  id: q.id,
  method: q.method,
  amount: q.amount,
  status: q.status,
  firm: q.firm,
  imageUrl: q.image_url,
  upiUrl: extra.upiUrl ?? null,
  payee: extra.payee ?? null,
  utr: q.utr,
  paymentId: q.payment_id,
  paidAt: q.paid_at,
});

/** UTR / reference as typed: spaces and dashes dropped. */
export const cleanRef = (s: string) => s.replace(/[\s-]+/g, "");
/** A UPI reference good enough to trace the payment: at least 6 letters/digits. */
export const UTR_RE = /^[A-Za-z0-9]{6,30}$/;

/**
 * Where a UPI reference (UTR, or its last digits) was already used, or null.
 * Matches on the end of the stored reference, so "UPI QR · 452187" and a full
 * 12-digit UTR ending in the same digits are both found. Cancelled bills and
 * QR requests don't count. Pharmacy can call this too.
 */
export async function refUsed(db: D1Database, ref: string, opts: { exceptCollect?: string } = {}): Promise<string | null> {
  const r = cleanRef(ref);
  if (r.length < 6) return null;
  const bill = await db.prepare("SELECT number FROM bills WHERE cancelled = 0 AND pay_ref IS NOT NULL AND substr(replace(pay_ref, ' ', ''), -?) = ? LIMIT 1").bind(r.length, r).first<{ number: string }>();
  if (bill) return `bill ${bill.number}`;
  const sale = await db.prepare("SELECT number FROM pharmacy_sales WHERE status != 'cancelled' AND pay_ref IS NOT NULL AND substr(replace(pay_ref, ' ', ''), -?) = ? LIMIT 1").bind(r.length, r).first<{ number: string }>();
  if (sale) return `pharmacy bill ${sale.number}`;
  const col = await db
    .prepare(
      `SELECT id, amount FROM collect_requests WHERE id != ? AND status NOT IN ('cancelled','refunded') AND utr IS NOT NULL AND length(utr) >= 6
         AND (substr(utr, -?) = ? OR substr(?, -length(utr)) = utr) LIMIT 1`,
    )
    .bind(opts.exceptCollect ?? "", r.length, r, r)
    .first<{ id: string; amount: number }>();
  if (col) return `a QR payment of ₹${col.amount}`;
  return null;
}

/** What the counter can offer, for showing the buttons. ?purpose=pharmacy gives Daksh's UPI ID. */
collectRoutes.get("/options", async (c) => {
  const s = await getSetting(c.env.DB, "payments");
  const rules = await getBillingRules(c.env.DB);
  const payee = payeeFor(s, c.req.query("purpose") ?? "visit");
  return c.json({ upiOwn: Boolean(payee.upiId), upiId: payee.upiId || null, payee: payee.name, firm: payee.firm, razorpayQr: Boolean(s.razorpayQr) && (await razorpayReady(c.env)), requireUtr: rules.requireUtr });
});

collectRoutes.post("/", async (c) => {
  const body = await readJson(c, z.object({ purpose: z.enum(["visit", "pharmacy"]), refId: z.string().max(60).optional(), amount: z.number().int().min(1).max(500_000), method: z.enum(["upi_own", "razorpay_qr"]), note: z.string().max(60).default("") }));
  allowed(c, body.purpose);
  const db = c.env.DB;
  const s = await getSetting(db, "payments");
  const id = newId("col");
  const ts = nowIso();
  if (body.method === "upi_own") {
    const payee = payeeFor(s, body.purpose);
    if (!payee.upiId) throw new ApiError(422, "Add the clinic's UPI ID in Settings → Payments first");
    await db
      .prepare("INSERT INTO collect_requests (id, purpose, ref_id, amount, method, firm, created_by, created_at) VALUES (?, ?, ?, ?, 'upi_own', ?, ?, ?)")
      .bind(id, body.purpose, body.refId ?? null, body.amount, payee.firm, c.get("user").id, ts)
      .run();
    const q = (await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(id).first<Collect>())!;
    return c.json(view(q, { upiUrl: upiLink(payee.upiId, payee.name, body.amount, body.note || payee.name), payee: `${payee.name} · ${payee.upiId}` }), 201);
  }
  if (!s.razorpayQr || !(await razorpayReady(c.env))) throw new ApiError(422, "Razorpay QR is not turned on in Settings → Payments");
  let qr;
  try {
    qr = await createQr(c.env, body.amount, body.note || "DSP Neuro Center", { purpose: body.purpose, ref: body.refId ?? "", collect: id });
  } catch (err) {
    throw new ApiError(502, `Razorpay: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Razorpay settles into DSP's account, whatever the purpose.
  await db
    .prepare("INSERT INTO collect_requests (id, purpose, ref_id, amount, method, provider_id, image_url, firm, created_by, created_at) VALUES (?, ?, ?, ?, 'razorpay_qr', ?, ?, 'dsp', ?, ?)")
    .bind(id, body.purpose, body.refId ?? null, body.amount, qr.id, qr.image_url, c.get("user").id, ts)
    .run();
  const q = (await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(id).first<Collect>())!;
  return c.json(view(q, { payee: "DSP Neuro Center (Razorpay)" }), 201);
});

/**
 * Razorpay says the QR was paid. An open request becomes "paid". A request
 * already cancelled or closed (the patient paid after staff gave up) becomes
 * "paid_orphan", so the money shows up in the UPI / card check and can be
 * refunded or used.
 */
export async function markCollectPaid(db: D1Database, providerId: string, paymentId: string | null) {
  const ts = nowIso();
  const r = await db.prepare("UPDATE collect_requests SET status = 'paid', payment_id = COALESCE(payment_id, ?), paid_at = COALESCE(paid_at, ?) WHERE provider_id = ? AND status = 'open'").bind(paymentId, ts, providerId).run();
  if (r.meta.changes) return "paid";
  const o = await db.prepare("UPDATE collect_requests SET status = 'paid_orphan', payment_id = COALESCE(payment_id, ?), paid_at = COALESCE(paid_at, ?) WHERE provider_id = ? AND status = 'cancelled'").bind(paymentId, ts, providerId).run();
  return o.meta.changes ? "paid_orphan" : null;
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

/** Own-UPI QR: staff confirm the money came in (soundbox / bank app) and note the UTR. */
collectRoutes.post("/:id/confirm", async (c) => {
  const body = await readJson(c, z.object({ utr: z.string().trim().max(30).optional() }));
  const db = c.env.DB;
  const q = await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(c.req.param("id")).first<Collect>();
  if (!q) throw new ApiError(404, "Payment request not found");
  allowed(c, q.purpose);
  if (q.method !== "upi_own") throw new ApiError(409, "Razorpay confirms this payment by itself");
  if (q.status !== "open") throw new ApiError(409, `Already ${q.status}`);
  const utr = body.utr ? cleanRef(body.utr) : "";
  const rules = await getBillingRules(db);
  if (rules.requireUtr && !UTR_RE.test(utr)) throw new ApiError(422, "Enter the UTR (or at least its last 6 digits) from the bank app or soundbox");
  if (utr) {
    const used = await refUsed(db, utr, { exceptCollect: q.id });
    if (used) throw new ApiError(409, `This UTR is already used on ${used}`);
  }
  const res = await db.batch([
    db.prepare("UPDATE collect_requests SET status = 'paid', utr = ?, paid_at = ? WHERE id = ? AND status = 'open'").bind(utr || null, nowIso(), q.id),
    auditStmt(db, c.get("user").id, "upi_received", "payment", q.id, { amount: q.amount, utr, firm: q.firm }),
  ]);
  if (!res[0]!.meta.changes) throw new ApiError(409, "Already confirmed");
  return c.json({ ok: true });
});

/**
 * Close a QR that wasn't paid. A Razorpay QR is checked first: if the patient
 * paid just now, it is marked paid instead of closed (and not refunded by
 * mistake).
 */
collectRoutes.post("/:id/cancel", async (c) => {
  const db = c.env.DB;
  const q = await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(c.req.param("id")).first<Collect>();
  if (!q) throw new ApiError(404, "Payment request not found");
  allowed(c, q.purpose);
  if (q.status !== "open") return c.json({ ok: true, status: q.status });
  if (q.method === "razorpay_qr" && q.provider_id) {
    const paid = await qrPaid(c.env, q.provider_id).catch(() => null);
    if (paid && paid.amount >= q.amount) {
      await markCollectPaid(db, q.provider_id, paid.paymentId);
      return c.json({ ok: false, status: "paid" });
    }
    await closeQr(c.env, q.provider_id);
  }
  await db.prepare("UPDATE collect_requests SET status = 'cancelled' WHERE id = ? AND status = 'open'").bind(q.id).run();
  return c.json({ ok: true, status: "cancelled" });
});

/**
 * Admin: give back a Razorpay QR payment that no bill used (paid after the QR
 * was closed, or paid and then not billed). Own-UPI payments are refunded
 * from the bank app; Razorpay can't send them back.
 */
collectRoutes.post("/:id/refund", async (c) => {
  const me = c.get("user");
  if (me.role !== "admin") throw new ApiError(403, "Only the admin can refund payments");
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3).max(200) }));
  const db = c.env.DB;
  const q = await db.prepare("SELECT * FROM collect_requests WHERE id = ?").bind(c.req.param("id")).first<Collect>();
  if (!q) throw new ApiError(404, "Payment request not found");
  if (!["paid", "paid_orphan"].includes(q.status)) throw new ApiError(409, q.status === "used" ? "A bill uses this payment. Cancel the bill first." : `Nothing to refund (${q.status})`);
  if (q.method !== "razorpay_qr" || !q.payment_id) throw new ApiError(409, "This was paid to your own UPI ID. Send it back from the bank app.");
  let r;
  try {
    r = await refundPayment(c.env, q.payment_id, q.amount);
  } catch (err) {
    throw new ApiError(502, `Razorpay: ${err instanceof Error ? err.message : String(err)}`);
  }
  await db.batch([
    db.prepare("UPDATE collect_requests SET status = 'refunded', refund_id = ? WHERE id = ? AND status IN ('paid','paid_orphan')").bind(r.id, q.id),
    auditStmt(db, me.id, "refund", "collect", q.id, { amount: q.amount, refundId: r.id, paymentId: q.payment_id, reason: body.reason }),
  ]);
  return c.json({ ok: true, refundId: r.id });
});

/**
 * A paid, unused QR payment for this purpose and amount. The returned
 * statement marks it used by `usedBy` (bill or sale id); put it in the same
 * batch as the bill.
 */
export async function useCollect(db: D1Database, id: string, purpose: string, refId: string | null, amount: number, usedBy: string | null = null) {
  const q = await db.prepare("SELECT * FROM collect_requests WHERE id = ? AND purpose = ?").bind(id, purpose).first<Collect>();
  if (!q || !["paid", "paid_orphan"].includes(q.status)) throw new ApiError(409, q?.status === "used" ? "This QR payment is already used on another bill" : "The QR payment is not confirmed yet");
  if (refId && q.ref_id && q.ref_id !== refId) throw new ApiError(409, "This QR payment is for another visit");
  if (q.amount !== amount) throw new ApiError(409, `QR payment was ₹${q.amount}, bill is ₹${amount}`);
  return {
    stmt: db.prepare("UPDATE collect_requests SET status = 'used', used_by = ? WHERE id = ? AND status IN ('paid','paid_orphan')").bind(usedBy, id),
    ref: [q.method === "razorpay_qr" ? "Razorpay QR" : "UPI QR", q.payment_id ?? q.utr].filter(Boolean).join(" · "),
    firm: q.firm,
  };
}
