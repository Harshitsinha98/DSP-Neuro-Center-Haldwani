/**
 * One bill per visit: consultation fee + every department charge + pharmacy,
 * collected at checkout in cash / UPI / card. Day-end collections report.
 */
import { maybeSendPrescriptions } from "../services/rxsend";
import { DEPARTMENTS, LAB_DEPARTMENTS, isDate, istNow, type Department } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../lib/auth";
import { newId } from "../lib/crypto";
import { auditStmt, getSettings, nowIso, type ServiceRow } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { getAppointment, tokenLabel } from "../services/booking";
import { paidOnline } from "../services/payments";
import { refundPayment } from "../services/razorpay";
import { labInvoiceStmts, loadLabInvoice } from "../services/lab";
import { useCollect } from "./collect";
import { itemLabel, type TaskItem } from "./workflow";

export const billingRoutes = new Hono<AppEnv>();

type Item = { label: string; amount: number; source?: string; testId?: string };
type BillRow = {
  id: string;
  number: string;
  appointment_id: string;
  patient_id: string;
  date: string;
  items: string;
  subtotal: number;
  discount: number;
  total: number;
  cash: number;
  upi: number;
  card: number;
  online: number;
  note: string | null;
  cancelled: number;
  cancelled_reason: string | null;
  created_by: string | null;
  created_at: string;
};

function view(b: BillRow & Record<string, unknown>) {
  return { ...b, items: JSON.parse(b.items) as Item[], cancelled: b.cancelled === 1 };
}

/** Financial year label for India (April–March), e.g. 26-27. */
function fy(date: string) {
  const y = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

async function nextBillNumber(db: D1Database, date: string) {
  const name = `bill_${fy(date)}`;
  await db.prepare("INSERT OR IGNORE INTO counters (name, value) VALUES (?, 0)").bind(name).run();
  const row = await db.prepare("UPDATE counters SET value = value + 1 WHERE name = ? RETURNING value").bind(name).first<{ value: number }>();
  return `DSP/${fy(date)}/${String(row!.value).padStart(4, "0")}`;
}

/** Suggested bill lines for a visit, which reception can edit before collecting. */
async function draftItems(db: D1Database, apptId: string): Promise<Item[]> {
  const a = await getAppointment(db, apptId);
  const svc = await db.prepare("SELECT * FROM services WHERE id = ?").bind(a.service_id).first<ServiceRow>();
  const items: Item[] = [];
  if (a.is_followup) items.push({ label: `${a.service_name_en} (follow-up, no fee)`, amount: 0, source: "service" });
  // A test booked directly (X-ray, NCV, …) is a Lotus Diagnostic service.
  else items.push({ label: a.service_name_en, amount: svc?.fee ?? 0, source: svc?.category === "diagnostics" ? "lab" : "service" });
  const { results: tasks } = await db
    .prepare("SELECT department, kind, title, instructions, result_note, amount, items FROM tasks WHERE appointment_id = ? AND status IN ('done','verified') AND amount IS NOT NULL AND kind IN ('test','pharmacy','consult') ORDER BY done_at")
    .bind(apptId)
    .all<{ department: Department; kind: string; title: string; instructions: string | null; result_note: string | null; amount: number; items: string | null }>();
  for (const t of tasks) {
    // Lab and imaging go on the Lotus Diagnostic bill; physio and day-care stay with the clinic.
    const lotus = LAB_DEPARTMENTS.includes(t.department);
    const list = t.kind === "test" && t.items ? (JSON.parse(t.items) as TaskItem[]) : null;
    if (list?.length) {
      // One line per test, each with its own amount.
      for (const i of list) items.push({ label: itemLabel(i).slice(0, 120), amount: i.amount ?? 0, source: lotus ? "test" : "procedure", ...(i.testId && lotus ? { testId: i.testId } : {}) });
      continue;
    }
    if (t.kind === "consult") {
      items.push({ label: `Consultation · ${t.title}`.slice(0, 120), amount: t.amount, source: "consult" });
      continue;
    }
    if (t.kind === "test") {
      items.push({ label: (t.instructions ? `${DEPARTMENTS[t.department]?.en ?? t.department} · ${t.instructions}` : DEPARTMENTS[t.department]?.en ?? t.department).slice(0, 120), amount: t.amount, source: lotus ? "test" : "procedure" });
      continue;
    }
    const name = t.kind === "pharmacy" ? `Medicines (pharmacy)${t.result_note?.startsWith("PH/") ? ` · bill ${t.result_note}` : ""}` : DEPARTMENTS[t.department]?.en ?? t.department;
    items.push({ label: t.instructions ? `${name} · ${t.instructions}`.slice(0, 120) : name, amount: t.amount, source: t.kind });
  }
  return items;
}

billingRoutes.get("/visits/:id/bill-draft", requirePermission("frontdesk.manage"), async (c) => {
  const db = c.env.DB;
  const existing = await db.prepare("SELECT * FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(c.req.param("id")).first<BillRow>();
  if (existing) return c.json({ existing: view(existing) });
  return c.json({ items: await draftItems(db, c.req.param("id")), prepaid: await paidOnline(db, c.req.param("id")) });
});

const billSchema = z.object({
  items: z.array(z.object({ label: z.string().trim().min(1).max(120), amount: z.number().int().min(0).max(1_000_000), source: z.string().max(20).optional(), testId: z.string().max(60).optional() })).min(1).max(60),
  payRef: z.string().trim().max(60).optional(),
  collectId: z.string().max(60).optional(), // QR payment that paid this bill
  discount: z.number().int().min(0).max(1_000_000).default(0),
  cash: z.number().int().min(0).max(1_000_000).default(0),
  upi: z.number().int().min(0).max(1_000_000).default(0),
  card: z.number().int().min(0).max(1_000_000).default(0),
  online: z.number().int().min(0).max(1_000_000).default(0),
  note: z.string().max(300).optional(),
});

/** Create the bill and complete the visit in one step. */
billingRoutes.post("/visits/:id/bill", requirePermission("frontdesk.manage"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const body = await readJson(c, billSchema);
  const a = await getAppointment(db, c.req.param("id"));
  if (await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(a.id).first()) throw new ApiError(409, "This visit already has a bill");
  const subtotal = body.items.reduce((s, i) => s + i.amount, 0);
  if (body.discount > subtotal) throw new ApiError(422, "Discount is more than the bill");
  const total = subtotal - body.discount;
  const prepaid = await paidOnline(db, a.id);
  if (body.online > prepaid) throw new ApiError(422, `Only ₹${prepaid} was paid online for this visit`);
  const paid = body.cash + body.upi + body.card + body.online;
  if (paid !== total) throw new ApiError(422, `Payments add up to ₹${paid}, bill total is ₹${total}`);
  const today = istNow().date;
  const id = newId("bil");
  const number = await nextBillNumber(db, today);
  const ts = nowIso();
  let payRef = body.payRef ?? null;
  // A QR payment counts as UPI and must match the UPI part of the bill.
  const qr = body.collectId ? await useCollect(db, body.collectId, "visit", a.id, body.upi) : null;
  if (qr) payRef = qr.ref;
  const lab = await labInvoiceStmts(db, { id, appointmentId: a.id, patientId: a.patient_id, date: today, items: body.items, subtotal, discount: body.discount, doctorName: a.doctor_name, userId: me.id });
  await db.batch([
    db
      .prepare(
        `INSERT INTO bills (id, number, appointment_id, patient_id, date, items, subtotal, discount, total, cash, upi, card, online, note, pay_ref, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, number, a.id, a.patient_id, today, JSON.stringify(body.items), subtotal, body.discount, total, body.cash, body.upi, body.card, body.online, body.note ?? null, payRef, me.id, ts),
    ...lab.stmts,
    ...(qr ? [qr.stmt] : []),
    db.prepare("UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE appointment_id = ? AND status IN ('waiting','pending','in_progress')").bind(ts, a.id),
    db.prepare("UPDATE appointments SET status = 'completed', stage = 'done', stage_at = ?, status_changed_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, ts, a.id),
    auditStmt(db, me.id, "bill", "appointment", a.id, { number, total, cash: body.cash, upi: body.upi, card: body.card }),
  ]);
  await maybeSendPrescriptions(c.env, c.executionCtx, a.id);
  return c.json({ id, number, labInvoiceId: lab.id, labNumber: lab.number }, 201);
});

billingRoutes.get("/bills/:id", requirePermission("patients.view"), async (c) => {
  const db = c.env.DB;
  const b = await db
    .prepare(
      `SELECT b.*, p.name AS patient_name, p.uid AS patient_uid, p.phone AS patient_phone, p.age AS patient_age, p.gender AS patient_gender,
              u.name AS created_name, s.code AS service_code, a.token_no, a.date AS visit_date
       FROM bills b JOIN patients p ON p.id = b.patient_id JOIN appointments a ON a.id = b.appointment_id JOIN services s ON s.id = a.service_id
       LEFT JOIN users u ON u.id = b.created_by WHERE b.id = ?`,
    )
    .bind(c.req.param("id"))
    .first<BillRow & { service_code: string; token_no: number }>();
  if (!b) throw new ApiError(404, "Bill not found");
  const { clinic } = await getSettings(db, ["clinic"]);
  const lab = await db.prepare("SELECT id, number, total, status FROM lab_invoices WHERE bill_id = ?").bind(b.id).first();
  return c.json({ bill: { ...view(b), token: tokenLabel(b) }, clinic, labInvoice: lab ?? null });
});

billingRoutes.post("/bills/:id/cancel", requirePermission("settings.manage"), async (c) => {
  const me = c.get("user");
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3).max(200) }));
  const db = c.env.DB;
  const res = await db.batch([
    db.prepare("UPDATE bills SET cancelled = 1, cancelled_reason = ?, cancelled_by = ? WHERE id = ? AND cancelled = 0").bind(body.reason, me.id, c.req.param("id")),
    db.prepare("UPDATE lab_invoices SET status = 'cancelled' WHERE bill_id = ?").bind(c.req.param("id")),
    auditStmt(db, me.id, "cancel_bill", "bill", c.req.param("id"), body),
  ]);
  if (!res[0]!.meta.changes) throw new ApiError(404, "Bill not found or already cancelled");
  return c.json({ ok: true });
});

/** Day-end cash report. */
billingRoutes.get("/reports/collections", requirePermission("reports.view"), async (c) => {
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const { results } = await c.env.DB.prepare(
    `SELECT b.id, b.number, b.total, b.discount, b.cash, b.upi, b.card, b.online, b.cancelled, b.cancelled_reason, b.created_at, b.items, b.pay_ref,
            p.name AS patient_name, p.uid AS patient_uid, u.name AS created_name
     FROM bills b JOIN patients p ON p.id = b.patient_id LEFT JOIN users u ON u.id = b.created_by WHERE b.date = ? ORDER BY b.created_at`,
  )
    .bind(date)
    .all<BillRow & { patient_name: string; patient_uid: string; created_name: string | null }>();
  const live = results.filter((b) => !b.cancelled);
  const sum = (k: "total" | "cash" | "upi" | "card" | "online" | "discount") => live.reduce((s, b) => s + b[k], 0);
  const { results: payments } = await c.env.DB.prepare(
    `SELECT y.id, y.amount, y.status, y.method, y.payment_id, y.paid_at, y.refund_id, p.name AS patient_name, s.code AS service_code, a.token_no, a.date AS visit_date, a.status AS visit_status
     FROM payments y JOIN appointments a ON a.id = y.appointment_id JOIN patients p ON p.id = y.patient_id JOIN services s ON s.id = a.service_id
     WHERE y.status IN ('paid','refund_due','refunded') AND (substr(y.paid_at, 1, 10) = ? OR a.date = ? OR y.status = 'refund_due') ORDER BY y.paid_at`,
  )
    .bind(date, date)
    .all<{ service_code: string; token_no: number }>();
  const labTotal = await c.env.DB.prepare("SELECT COALESCE(SUM(total), 0) AS n FROM lab_invoices WHERE date = ? AND status = 'paid'").bind(date).first<{ n: number }>();
  return c.json({
    date,
    totals: { bills: live.length, total: sum("total"), cash: sum("cash"), upi: sum("upi"), card: sum("card"), online: sum("online"), discount: sum("discount"), lab: labTotal?.n ?? 0 },
    bills: results.map((b) => view(b)),
    payments: payments.map((p) => ({ ...p, token: tokenLabel(p) })),
  });
});

/** Refund an online payment through Razorpay (admin only). */
billingRoutes.post("/payments/:id/refund", requirePermission("settings.manage"), async (c) => {
  const me = c.get("user");
  const db = c.env.DB;
  const p = await db.prepare("SELECT * FROM payments WHERE id = ?").bind(c.req.param("id")).first<{ id: string; payment_id: string | null; amount: number; status: string; appointment_id: string }>();
  if (!p || !p.payment_id || !["paid", "refund_due"].includes(p.status)) throw new ApiError(409, "Nothing to refund");
  const used = await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0 AND online > 0").bind(p.appointment_id).first();
  if (used) throw new ApiError(409, "This payment is part of a bill. Cancel the bill first.");
  const r = await refundPayment(c.env, p.payment_id, p.amount);
  await db.batch([
    db.prepare("UPDATE payments SET status = 'refunded', refund_id = ?, updated_at = ? WHERE id = ?").bind(r.id, nowIso(), p.id),
    auditStmt(db, me.id, "refund", "payment", p.id, { amount: p.amount, refundId: r.id }),
  ]);
  return c.json({ ok: true, refundId: r.id });
});

// ─── Lotus Diagnostic invoices ─────────────────────────────────────────────

billingRoutes.get("/lab-invoices/:id", requirePermission("patients.view"), async (c) => {
  const r = await loadLabInvoice(c.env.DB, c.req.param("id"));
  if (!r) throw new ApiError(404, "Invoice not found");
  const { share_token: _t, ...invoice } = r.invoice;
  return c.json({ ...r, invoice });
});

billingRoutes.get("/lab-invoices/:id/share", requirePermission("patients.view"), async (c) => {
  const r = await loadLabInvoice(c.env.DB, c.req.param("id"));
  if (!r) throw new ApiError(404, "Invoice not found");
  const url = `${c.env.PUBLIC_SITE_URL}/lab-bill?id=${r.invoice.id}&t=${r.invoice.share_token}`;
  const text = `नमस्ते ${String(r.invoice.patient_name).split(" ")[0]}, ${r.store.name} (DSP Neuro Center) का बिल ${r.invoice.number}: ₹${r.invoice.total}\n${url}`;
  return c.json({ url, text, waUrl: `https://wa.me/${r.invoice.patient_phone}?text=${encodeURIComponent(text)}` });
});

billingRoutes.get("/reports/lab", requirePermission("reports.view"), async (c) => {
  const from = c.req.query("from") ?? istNow().date;
  const to = c.req.query("to") ?? istNow().date;
  if (!isDate(from) || !isDate(to)) throw new ApiError(422, "Dates must be YYYY-MM-DD");
  const { results } = await c.env.DB.prepare(
    "SELECT l.id, l.number, l.date, l.total, l.taxable, l.cgst, l.sgst, l.status, p.name AS patient_name FROM lab_invoices l JOIN patients p ON p.id = l.patient_id WHERE l.date BETWEEN ? AND ? ORDER BY l.created_at",
  )
    .bind(from, to)
    .all<{ total: number; taxable: number; cgst: number; sgst: number; status: string }>();
  const live = results.filter((r) => r.status === "paid");
  const sum = (k: "total" | "taxable" | "cgst" | "sgst") => Math.round(live.reduce((s, r) => s + r[k], 0) * 100) / 100;
  return c.json({ from, to, invoices: results, totals: { count: live.length, total: sum("total"), taxable: sum("taxable"), cgst: sum("cgst"), sgst: sum("sgst") } });
});
