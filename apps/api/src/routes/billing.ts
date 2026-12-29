/**
 * One bill per visit, collected at checkout in cash / UPI / card: the clinic's
 * (DSP's) charges, plus the Lotus Diagnostic tests and Daksh Medical Store
 * checkout medicines that reception collects on their behalf. Day-end
 * collections report.
 *
 * The lines come from the visit (consultation fee, department tasks, pharmacy
 * bill). Reception can't quietly change them: the server rebuilds the draft
 * and each changed or removed line needs a reason, which is kept on the bill.
 */
import { DEPARTMENTS, LAB_DEPARTMENTS, isDate, istNow, type Department } from "@dsp/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../lib/auth";
import { newId } from "../lib/crypto";
import { auditStmt, getBillingRules, getSettings, nowIso, type ServiceRow } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { getAppointment, tokenLabel, type AppointmentView } from "../services/booking";
import { firmSplit, isLabItem, isPharmacyItem, labInvoiceStmts, loadLabInvoice } from "../services/lab";
import { scheduleValidityReminder } from "../services/notifications";
import { paidOnline } from "../services/payments";
import { refundPayment } from "../services/razorpay";
import { maybeSendPrescriptions } from "../services/rxsend";
import { assertPatientAccess } from "../services/doctors";
import { UTR_RE, cleanRef, refUsed, useCollect } from "./collect";
import { itemLabel, type TaskItem } from "./workflow";

export const billingRoutes = new Hono<AppEnv>();

/**
 * A bill line. `key` ties a line to where it came from on the visit ("svc" =
 * the booked service, "t:<task>" or "t:<task>:<n>" = a department task or one
 * test on it); lines without a key were added by hand ("extra", or a test
 * picked from the list). `dept` is the department, for the owner's reports.
 */
export type Item = { label: string; amount: number; source?: string; testId?: string; key?: string; dept?: string };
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
  pay_ref: string | null;
  cancelled: number;
  cancelled_reason: string | null;
  cancelled_at: string | null;
  discount_reason: string | null;
  adjustments: string | null;
  created_by: string | null;
  created_at: string;
};

function view(b: BillRow & Record<string, unknown>) {
  return { ...b, items: JSON.parse(b.items) as Item[], adjustments: b.adjustments ? (JSON.parse(b.adjustments) as Change[]) : [], cancelled: b.cancelled === 1 };
}

/** IST calendar date of a stored UTC timestamp, in SQL. */
export const istDateSql = (col: string) => `substr(datetime(${col}, '+330 minutes'), 1, 10)`;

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

/** Numbers taken for a bill that then failed to save: kept for the GST document summary (Rule 46). */
async function voidNumbers(db: D1Database, taken: [string, string][], err: unknown) {
  if (!taken.length) return;
  const reason = String((err as Error)?.message ?? err).slice(0, 200);
  await db
    .batch(taken.map(([series, number]) => db.prepare("INSERT OR IGNORE INTO number_voids (series, number, reason, created_at) VALUES (?, ?, ?, ?)").bind(series, number, reason, nowIso())))
    .catch(() => {});
}

/** Fails the batch when the statement just before it changed no row. json() of a non-JSON string raises "malformed JSON". */
const guard = (db: D1Database) => db.prepare("SELECT json(CASE WHEN changes() = 0 THEN 'guard' ELSE '1' END)");
const isGuard = (err: unknown) => /malformed JSON/i.test(String(err));

type TaskRow = { id: string; department: Department; kind: string; title: string; instructions: string | null; result_note: string | null; amount: number | null; items: string | null };

/**
 * The visit's charges as the server sees them. Reception's bill must match
 * these lines (or say why not). Tasks waiting for a report (sample taken,
 * report later) are charged now.
 */
export async function draftItems(db: D1Database, a: AppointmentView): Promise<Item[]> {
  const svc = await db.prepare("SELECT * FROM services WHERE id = ?").bind(a.service_id).first<ServiceRow>();
  const { results: tasks } = await db
    .prepare(
      `SELECT id, department, kind, title, instructions, result_note, amount, items FROM tasks
       WHERE appointment_id = ? AND status IN ('done','verified','awaiting_report') AND kind IN ('test','pharmacy','consult')
         AND (amount IS NOT NULL OR (kind = 'test' AND items IS NOT NULL))
       ORDER BY done_at, created_at, id`,
    )
    .bind(a.id)
    .all<TaskRow>();
  const lists = new Map(tasks.map((t) => [t.id, t.kind === "test" && t.items ? (JSON.parse(t.items) as TaskItem[]) : null]));
  const items: Item[] = [];
  const diagnostics = svc?.category === "diagnostics";
  // A test booked directly (X-ray, NCV, a tests-only visit) is charged through
  // the department's task once the technician has entered it; charging the
  // booked service as well would bill the patient twice.
  const labCharged = tasks.some((t) => t.kind === "test" && LAB_DEPARTMENTS.includes(t.department) && ((lists.get(t.id)?.length ?? 0) > 0 || t.amount != null));
  if (diagnostics) {
    if (!a.is_followup && svc.fee && !labCharged) items.push({ key: "svc", label: a.service_name_en, amount: svc.fee, source: "lab", dept: "diagnostics" });
  } else if (a.is_followup) items.push({ key: "svc", label: `${a.service_name_en} (follow-up, no fee)`, amount: 0, source: "service", dept: "opd" });
  else items.push({ key: "svc", label: a.service_name_en, amount: svc?.fee ?? 0, source: "service", dept: "opd" });

  for (const t of tasks) {
    // Lab and imaging go on the Lotus Diagnostic bill; physio and day-care stay with the clinic.
    const lotus = LAB_DEPARTMENTS.includes(t.department);
    const list = lists.get(t.id);
    const deptName = DEPARTMENTS[t.department]?.en ?? t.department;
    if (list?.length) {
      // One line per test, each with its own amount.
      list.forEach((i, n) =>
        items.push({ key: `t:${t.id}:${n}`, label: itemLabel(i).slice(0, 120), amount: i.amount ?? 0, source: lotus ? "test" : "procedure", dept: t.department, ...(i.testId && lotus ? { testId: i.testId } : {}) }),
      );
      continue;
    }
    if (t.amount == null) continue;
    const key = `t:${t.id}`;
    if (t.kind === "consult") {
      items.push({ key, label: `Consultation · ${t.title}`.slice(0, 120), amount: t.amount, source: "consult", dept: "consult" });
      continue;
    }
    if (t.kind === "test") {
      items.push({ key, label: (t.instructions ? `${deptName} · ${t.instructions}` : deptName).slice(0, 120), amount: t.amount, source: lotus ? "test" : "procedure", dept: t.department });
      continue;
    }
    const name = `Medicines (pharmacy)${t.result_note?.startsWith("PH/") ? ` · bill ${t.result_note}` : ""}`;
    items.push({ key, label: (t.instructions ? `${name} · ${t.instructions}` : name).slice(0, 120), amount: t.amount, source: "pharmacy", dept: "pharmacy" });
  }
  return items;
}

const STALE = "The visit's charges changed after checkout was opened. Close checkout and open it again.";
type Posted = { label: string; amount: number; source?: string; testId?: string; key?: string };
type Adjustment = { key: string; newAmount?: number; removed?: boolean; reason: string };
/** A line changed from the draft: `to` null = removed. */
type Change = { key: string; label: string; from: number; to: number | null; reason: string };

/**
 * Checks the posted lines against the draft. A line from the visit keeps its
 * label, source and test; its amount can change, or it can be removed, only
 * with an adjustment `{key, newAmount | removed, reason}`. Lines without a
 * key are extras (clinic revenue), or a test picked from the test list.
 */
async function lockLines(db: D1Database, draft: Item[], posted: Posted[], adjustments: Adjustment[]) {
  const byKey = new Map(draft.map((d) => [d.key!, d]));
  const adj = new Map<string, Adjustment>();
  for (const x of adjustments) {
    if (!byKey.has(x.key)) throw new ApiError(409, STALE);
    if (adj.has(x.key)) throw new ApiError(422, "Two changes for the same line");
    adj.set(x.key, x);
  }
  const out: Item[] = [];
  const changes: Change[] = [];
  const seen = new Set<string>();
  for (const p of posted) {
    if (p.key) {
      const d = byKey.get(p.key);
      if (!d) throw new ApiError(409, STALE);
      if (seen.has(p.key)) throw new ApiError(422, `"${d.label}" is on the bill twice`);
      seen.add(p.key);
      if ((p.source ?? "") !== (d.source ?? "") || (p.testId ?? "") !== (d.testId ?? "")) throw new ApiError(422, `"${d.label}" comes from the visit and can't be changed to another kind of charge`);
      if (p.amount !== d.amount) {
        const a = adj.get(p.key);
        if (!a || a.removed || a.newAmount !== p.amount) throw new ApiError(422, `Give a reason for changing "${d.label}" from ₹${d.amount} to ₹${p.amount}`);
        changes.push({ key: p.key, label: d.label, from: d.amount, to: p.amount, reason: a.reason });
      }
      out.push({ ...d, amount: p.amount });
      continue;
    }
    const source = p.source ?? "extra";
    if (source === "test") {
      if (!p.testId) throw new ApiError(422, `"${p.label}": pick the test from the list so it goes on the Lotus Diagnostic bill`);
      out.push({ label: p.label, amount: p.amount, source: "test", testId: p.testId });
    } else if (source === "extra") out.push({ label: p.label, amount: p.amount, source: "extra", dept: "extra" });
    else throw new ApiError(422, `"${p.label}": only charges from the visit can be marked "${source}". Add it as an extra item.`);
  }
  for (const d of draft) {
    if (seen.has(d.key!)) continue;
    const a = adj.get(d.key!);
    // A ₹0 line (follow-up, no fee) can go without a reason.
    if (d.amount === 0 && !a) continue;
    if (!a?.removed) throw new ApiError(422, `"${d.label}" was removed. Give a reason for removing it.`);
    changes.push({ key: d.key!, label: d.label, from: d.amount, to: null, reason: a.reason });
  }
  // A test added by hand must be a real test from the list.
  const manual = [...new Set(out.filter((i) => !i.key && i.source === "test").map((i) => i.testId!))];
  if (manual.length) {
    const { results } = await db.prepare(`SELECT id, department FROM lab_tests WHERE active = 1 AND id IN (${manual.map(() => "?").join(",")})`).bind(...manual).all<{ id: string; department: string }>();
    const dept = new Map(results.map((r) => [r.id, r.department]));
    for (const i of out) {
      if (i.key || i.source !== "test") continue;
      const d = dept.get(i.testId!);
      if (!d) throw new ApiError(422, `"${i.label}" is not in the test list`);
      i.dept = d;
    }
  }
  return { items: out, changes };
}

billingRoutes.get("/visits/:id/bill-draft", requirePermission("frontdesk.manage"), async (c) => {
  const db = c.env.DB;
  const existing = await db.prepare("SELECT * FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(c.req.param("id")).first<BillRow>();
  if (existing) return c.json({ existing: view(existing) });
  const a = await getAppointment(db, c.req.param("id"));
  const rules = await getBillingRules(db);
  const closed = await db.prepare("SELECT 1 FROM day_close WHERE date = ? AND counter = 'reception'").bind(istNow().date).first();
  // A bill cancelled earlier for this visit: show why, so the re-bill is checked.
  const last = await db.prepare("SELECT number, cancelled_reason FROM bills WHERE appointment_id = ? AND cancelled = 1 ORDER BY created_at DESC LIMIT 1").bind(a.id).first<{ number: string; cancelled_reason: string | null }>();
  return c.json({
    items: await draftItems(db, a),
    prepaid: await paidOnline(db, a.id),
    rules: { discountCapPct: rules.discountCapPct, requireUtr: rules.requireUtr },
    dayClosed: Boolean(closed),
    cancelledBill: last ?? null,
  });
});

const billSchema = z.object({
  items: z.array(z.object({ label: z.string().trim().min(1).max(120), amount: z.number().int().min(0).max(1_000_000), source: z.string().max(20).optional(), testId: z.string().max(60).optional(), key: z.string().max(80).optional() })).min(1).max(60),
  /** Why a line from the visit was changed or removed. */
  adjustments: z
    .array(z.object({ key: z.string().max(80), newAmount: z.number().int().min(0).max(1_000_000).optional(), removed: z.boolean().optional(), reason: z.string().trim().min(3, "Give a reason (at least 3 letters)").max(200) }))
    .max(60)
    .default([]),
  payRef: z.string().trim().max(60).optional(), // UTR / card slip number
  collectId: z.string().max(60).optional(), // QR payment that paid this bill
  discount: z.number().int().min(0).max(1_000_000).default(0),
  discountReason: z.string().trim().max(200).optional(),
  cash: z.number().int().min(0).max(1_000_000).default(0),
  upi: z.number().int().min(0).max(1_000_000).default(0),
  card: z.number().int().min(0).max(1_000_000).default(0),
  online: z.number().int().min(0).max(1_000_000).default(0),
  /** Admin only: don't use the online prepayment on this bill, mark it to be refunded. */
  refundPrepaid: z.boolean().default(false),
  note: z.string().max(300).optional(),
});

/** Create the bill and complete the visit in one step. */
billingRoutes.post("/visits/:id/bill", requirePermission("frontdesk.manage"), async (c) => {
  const me = c.get("user");
  const admin = me.role === "admin";
  const db = c.env.DB;
  const body = await readJson(c, billSchema);
  const a = await getAppointment(db, c.req.param("id"));
  if (a.status === "cancelled" || a.status === "no_show") throw new ApiError(409, `This visit is ${a.status === "no_show" ? "marked no-show" : "cancelled"} and can't be billed`);
  if (await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(a.id).first()) throw new ApiError(409, "This visit already has a bill");
  const today = istNow().date;
  if (!admin && (await db.prepare("SELECT 1 FROM day_close WHERE date = ? AND counter = 'reception'").bind(today).first())) throw new ApiError(409, "Day closed. Ask the admin to make this bill.");
  const rules = await getBillingRules(db);

  const { items, changes } = await lockLines(db, await draftItems(db, a), body.items, body.adjustments);
  const subtotal = items.reduce((s, i) => s + i.amount, 0);
  const split = firmSplit(items, body.discount);
  // Medicines are not discounted on the visit bill (the PH bill is Daksh's own document).
  if (body.discount > split.discountBase) throw new ApiError(422, `Discount can't be more than the clinic and test charges (₹${split.discountBase}). Medicines are not discounted here.`);
  const discountReason = body.discountReason?.trim() || null;
  if (body.discount > 0 && (!discountReason || discountReason.length < 3)) throw new ApiError(422, "Give a reason for the discount");
  const cap = Math.floor((split.discountBase * rules.discountCapPct) / 100);
  if (!admin && body.discount > cap) throw new ApiError(403, `A discount above ${rules.discountCapPct}% (₹${cap}) needs the admin`);
  const total = subtotal - body.discount;

  // Money paid online in advance is used first, all of it (up to the bill), unless the admin sends it back.
  const prepaid = await paidOnline(db, a.id);
  if (body.refundPrepaid) {
    if (!admin) throw new ApiError(403, "Only the admin can mark an online payment for refund");
    if (!prepaid) throw new ApiError(422, "Nothing was paid online for this visit");
    if (body.online) throw new ApiError(422, "Online must be ₹0 when the online payment is to be refunded");
  } else if (body.online !== Math.min(prepaid, total)) {
    throw new ApiError(422, prepaid ? `₹${prepaid} was paid online for this visit: use ₹${Math.min(prepaid, total)} of it on this bill` : "Nothing was paid online for this visit");
  }
  const paid = body.cash + body.upi + body.card + body.online;
  if (paid !== total) throw new ApiError(422, `Payments add up to ₹${paid}, bill total is ₹${total}`);

  const id = newId("bil");
  let payRef = body.payRef?.trim() || null;
  // A QR payment counts as UPI and must match the UPI part of the bill.
  const qr = body.collectId ? await useCollect(db, body.collectId, "visit", a.id, body.upi, id) : null;
  if (qr) payRef = qr.ref;
  else if (body.upi > 0 || body.card > 0) {
    const ref = payRef ? cleanRef(payRef) : "";
    if (rules.requireUtr && body.upi > 0 && !UTR_RE.test(ref)) throw new ApiError(422, "Enter the UPI reference: the UTR, or at least its last 6 digits");
    if (rules.requireUtr && body.card > 0 && ref.length < 4) throw new ApiError(422, "Enter the card slip number (approval code)");
    if (body.upi > 0 && ref) {
      const used = await refUsed(db, ref);
      if (used) throw new ApiError(409, `This UTR is already used on ${used}`);
    }
    payRef = ref || null;
  }

  // Every check has passed: only now take the DSP and LD numbers.
  const ts = nowIso();
  const taken: [string, string][] = [];
  let number = "";
  let lab: Awaited<ReturnType<typeof labInvoiceStmts>>;
  try {
    number = await nextBillNumber(db, today);
    taken.push(["DSP", number]);
    lab = await labInvoiceStmts(db, { id, appointmentId: a.id, patientId: a.patient_id, date: today, items, subtotal, discount: body.discount, doctorName: a.doctor_name, userId: me.id });
    if (lab.number) taken.push(["LD", lab.number]);
    await db.batch([
      db
        .prepare(
          `INSERT INTO bills (id, number, appointment_id, patient_id, date, items, subtotal, discount, discount_reason, adjustments, total, cash, upi, card, online, note, pay_ref, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, number, a.id, a.patient_id, today, JSON.stringify(items), subtotal, body.discount, discountReason, changes.length ? JSON.stringify(changes) : null, total, body.cash, body.upi, body.card, body.online, body.note ?? null, payRef, me.id, ts),
      ...lab.stmts,
      ...(qr ? [qr.stmt, guard(db)] : []),
      db.prepare("UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE appointment_id = ? AND status IN ('waiting','pending','in_progress')").bind(ts, a.id),
      db.prepare("UPDATE appointments SET status = 'completed', stage = 'done', stage_at = ?, status_changed_at = ?, updated_at = ? WHERE id = ?").bind(ts, ts, ts, a.id),
      ...(body.refundPrepaid ? [db.prepare("UPDATE payments SET status = 'refund_due', updated_at = ? WHERE appointment_id = ? AND status = 'paid'").bind(ts, a.id)] : []),
      auditStmt(db, me.id, "bill", "appointment", a.id, {
        number,
        total,
        cash: body.cash,
        upi: body.upi,
        card: body.card,
        online: body.online,
        discount: body.discount,
        discountReason,
        ...(changes.length ? { adjustments: changes } : {}),
        ...(body.refundPrepaid ? { refundPrepaid: prepaid } : {}),
      }),
    ]);
  } catch (err) {
    await voidNumbers(db, taken, err);
    if (isGuard(err)) throw new ApiError(409, "This QR payment was just used on another bill");
    if (/UNIQUE/i.test(String(err)) && /bills/i.test(String(err))) throw new ApiError(409, "This visit already has a bill");
    throw err;
  }
  // Same as completing a visit from the bookings list: remind before the free follow-up ends.
  await scheduleValidityReminder(db, a).catch((err) => console.error(JSON.stringify({ msg: "validity_reminder_failed", error: String(err) })));
  await maybeSendPrescriptions(c.env, c.executionCtx, a.id);
  return c.json({ id, number, total, labInvoiceId: lab.id, labNumber: lab.number }, 201);
});

billingRoutes.get("/bills/:id", requirePermission("patients.view"), async (c) => {
  const db = c.env.DB;
  const b = await db
    .prepare(
      `SELECT b.*, p.name AS patient_name, p.uid AS patient_uid, p.phone AS patient_phone, p.age AS patient_age, p.gender AS patient_gender,
              u.name AS created_name, cu.name AS cancelled_name, s.code AS service_code, a.token_no, a.date AS visit_date
       FROM bills b JOIN patients p ON p.id = b.patient_id JOIN appointments a ON a.id = b.appointment_id JOIN services s ON s.id = a.service_id
       LEFT JOIN users u ON u.id = b.created_by LEFT JOIN users cu ON cu.id = b.cancelled_by WHERE b.id = ?`,
    )
    .bind(c.req.param("id"))
    .first<BillRow & { service_code: string; token_no: number }>();
  if (!b) throw new ApiError(404, "Bill not found");
  const access = await assertPatientAccess(c, b.patient_id, "billing");
  if (access.hide.includes("contact")) (b as Record<string, unknown>).patient_phone = null;
  const { clinic } = await getSettings(db, ["clinic"]);
  const lab = await db.prepare("SELECT id, number, total, status FROM lab_invoices WHERE bill_id = ?").bind(b.id).first<{ id: string; number: string; total: number; status: string }>();
  const bill = view(b);
  const split = firmSplit(bill.items, b.discount);
  // Daksh Medical Store bills (PH/…) whose medicines were paid at this checkout.
  const { results: sales } = await db.prepare("SELECT id, number, total, status FROM pharmacy_sales WHERE appointment_id = ? AND pay_mode = 'checkout' ORDER BY created_at").bind(b.appointment_id).all<{ id: string; number: string; total: number; status: string }>();
  const dakshBills = bill.items.filter(isPharmacyItem).map((i) => {
    const num = /PH\/\d\d-\d\d\/\d+/.exec(i.label)?.[0] ?? null;
    return { label: i.label, number: num, saleId: sales.find((s) => s.number === num)?.id ?? null, amount: i.amount };
  });
  return c.json({
    bill: { ...bill, token: tokenLabel(b) },
    clinic,
    labInvoice: lab ?? null,
    firms: {
      clinic: { items: bill.items.filter((i) => !isLabItem(i) && !isPharmacyItem(i)), gross: split.clinicGross, discount: split.clinicDiscount, total: split.clinic },
      lotus: split.lotusGross ? { id: lab?.id ?? null, number: lab?.number ?? null, status: lab?.status ?? null, items: bill.items.filter(isLabItem), gross: split.lotusGross, discount: split.lotusDiscount, total: split.lotus } : null,
      daksh: split.daksh ? { bills: dakshBills, total: split.daksh } : null,
    },
  });
});

/**
 * Cancel & re-bill (admin only). The visit goes back to checkout so reception
 * can make a new bill; a QR payment used by this bill can pay the new one; the
 * Lotus invoice is cancelled with it. A checkout pharmacy sale stays (the
 * medicines were given) and is on the new draft again. Online prepayment is
 * untouched, so it applies to the new bill.
 */
billingRoutes.post("/bills/:id/cancel", async (c) => {
  const me = c.get("user");
  if (me.role !== "admin") throw new ApiError(403, "Only the admin can cancel a bill");
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3, "Give a reason (at least 3 letters)").max(200) }));
  const db = c.env.DB;
  const id = c.req.param("id");
  const b = await db.prepare("SELECT id, number, appointment_id, total, cancelled FROM bills WHERE id = ?").bind(id).first<{ id: string; number: string; appointment_id: string; total: number; cancelled: number }>();
  if (!b) throw new ApiError(404, "Bill not found");
  if (b.cancelled) throw new ApiError(409, "Already cancelled");
  const ts = nowIso();
  // The other statements only act if this request is the one that cancelled the bill.
  const mine = "EXISTS (SELECT 1 FROM bills WHERE id = ? AND cancelled = 1 AND cancelled_at = ?)";
  const res = await db.batch([
    db.prepare("UPDATE bills SET cancelled = 1, cancelled_reason = ?, cancelled_by = ?, cancelled_at = ? WHERE id = ? AND cancelled = 0").bind(body.reason, me.id, ts, id),
    db.prepare(`UPDATE lab_invoices SET status = 'cancelled' WHERE bill_id = ? AND ${mine}`).bind(id, id, ts),
    db.prepare(`UPDATE collect_requests SET status = 'paid', used_by = NULL WHERE used_by = ? AND status = 'used' AND ${mine}`).bind(id, id, ts),
    db
      .prepare(
        `UPDATE appointments SET status = CASE WHEN sent_to_doctor_at IS NOT NULL THEN 'in_consultation' ELSE 'arrived' END, stage = 'checkout', stage_at = ?, status_changed_at = ?, updated_at = ?
         WHERE id = ? AND ${mine}`,
      )
      .bind(ts, ts, ts, b.appointment_id, id, ts),
    auditStmt(db, me.id, "cancel_bill", "bill", id, { reason: body.reason, number: b.number, total: b.total }),
  ]);
  if (!res[0]!.meta.changes) throw new ApiError(409, "Already cancelled");
  return c.json({ ok: true, appointmentId: b.appointment_id, qrReleased: res[2]!.meta.changes > 0 });
});

type CollBill = BillRow & { patient_name: string; patient_uid: string; created_name: string | null; cancelled_name: string | null; cancelled_date: string | null };
const MONEY = ["total", "cash", "upi", "card", "online", "discount"] as const;
type Money = Record<(typeof MONEY)[number], number>;
const sumMoney = (list: Money[]) => Object.fromEntries(MONEY.map((k) => [k, list.reduce((s, b) => s + b[k], 0)])) as Money;

/**
 * One day's money at reception. A bill counts on the day it was made. A bill
 * cancelled on a later day still counts on its own day (marked "cancelled
 * later") and shows as a minus on the day it was cancelled, so a printed day
 * report never changes afterwards. A bill made and cancelled the same day
 * counts nowhere.
 */
export async function dayCollections(db: D1Database, date: string) {
  const cols = `b.id, b.number, b.date, b.appointment_id, b.total, b.discount, b.discount_reason, b.cash, b.upi, b.card, b.online, b.cancelled, b.cancelled_reason, b.cancelled_at, b.created_at, b.items, b.pay_ref, b.adjustments,
                p.name AS patient_name, p.uid AS patient_uid, u.name AS created_name, cu.name AS cancelled_name, ${istDateSql("b.cancelled_at")} AS cancelled_date`;
  const from = "FROM bills b JOIN patients p ON p.id = b.patient_id LEFT JOIN users u ON u.id = b.created_by LEFT JOIN users cu ON cu.id = b.cancelled_by";
  const { results } = await db.prepare(`SELECT ${cols} ${from} WHERE b.date = ? ORDER BY b.created_at`).bind(date).all<CollBill>();
  const { results: cancels } = await db
    .prepare(`SELECT ${cols} ${from} WHERE b.cancelled = 1 AND b.cancelled_at IS NOT NULL AND ${istDateSql("b.cancelled_at")} = ? AND b.date < ? ORDER BY b.cancelled_at`)
    .bind(date, date)
    .all<CollBill>();
  const counted = results.filter((b) => !b.cancelled || (b.cancelled_date && b.cancelled_date > date));
  const gross = sumMoney(counted);
  const minus = sumMoney(cancels);
  const net = Object.fromEntries(MONEY.map((k) => [k, gross[k] - minus[k]])) as Money;
  return {
    bills: results.map((b) => ({ ...view(b), cancelled_later: b.cancelled && b.cancelled_date && b.cancelled_date > date ? b.cancelled_date : null })),
    cancellations: cancels.map((b) => ({ ...view(b), bill_date: b.date })),
    gross: { ...gross, bills: counted.length },
    minus: { ...minus, bills: cancels.length },
    net: { ...net, bills: counted.length },
  };
}

/** Pharmacy counter sales (not through the visit bill) on a day, by mode, and refunds paid out. Read-only on the pharmacy tables. */
export async function dakshCounter(db: D1Database, date: string) {
  const { results: byMode } = await db
    .prepare("SELECT pay_mode AS mode, COUNT(*) AS n, COALESCE(SUM(total), 0) AS total FROM pharmacy_sales WHERE date = ? AND pay_mode != 'checkout' AND status != 'cancelled' GROUP BY pay_mode")
    .bind(date)
    .all<{ mode: string; n: number; total: number }>();
  // Returns handed back as money. A return on a checkout sale before the visit was billed only lowered the bill.
  const { results: refunds } = await db
    .prepare(
      `SELECT COALESCE(r.refund_mode, 'cash') AS mode, COUNT(*) AS n, COALESCE(SUM(r.total), 0) AS total
       FROM pharmacy_returns r JOIN pharmacy_sales s ON s.id = r.sale_id
       WHERE COALESCE(r.date, ${istDateSql("r.created_at")}) = ? AND COALESCE(r.refund_mode, 'cash') != 'bill'
         AND (s.pay_mode != 'checkout' OR EXISTS (SELECT 1 FROM bills b WHERE b.appointment_id = s.appointment_id AND b.cancelled = 0 AND b.created_at < r.created_at))
       GROUP BY COALESCE(r.refund_mode, 'cash')`,
    )
    .bind(date)
    .all<{ mode: string; n: number; total: number }>();
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const sales = byMode.reduce((s, m) => s + m.total, 0);
  const refunded = r2(refunds.reduce((s, m) => s + m.total, 0));
  return { byMode, refunds, sales, refunded, net: r2(sales - refunded) };
}

/** Day-end cash report. */
billingRoutes.get("/reports/collections", requirePermission("reports.view"), async (c) => {
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const db = c.env.DB;
  const day = await dayCollections(db, date);
  const { results: payments } = await db
    .prepare(
      `SELECT y.id, y.amount, y.status, y.method, y.payment_id, y.paid_at, y.refund_id, p.name AS patient_name, s.code AS service_code, a.token_no, a.date AS visit_date, a.status AS visit_status
       FROM payments y JOIN appointments a ON a.id = y.appointment_id JOIN patients p ON p.id = y.patient_id JOIN services s ON s.id = a.service_id
       WHERE y.status IN ('paid','refund_due','refunded') AND (${istDateSql("y.paid_at")} = ? OR a.date = ? OR y.status = 'refund_due') ORDER BY y.paid_at`,
    )
    .bind(date, date)
    .all<{ service_code: string; token_no: number }>();
  const labTotal = await db.prepare("SELECT COALESCE(SUM(total), 0) AS n FROM lab_invoices WHERE date = ? AND status = 'paid'").bind(date).first<{ n: number }>();
  const close = await db.prepare("SELECT d.*, u.name AS closed_name FROM day_close d LEFT JOIN users u ON u.id = d.closed_by WHERE d.date = ? AND d.counter = 'reception'").bind(date).first();
  return c.json({
    date,
    totals: { ...day.net, lab: labTotal?.n ?? 0 },
    gross: day.gross,
    cancelledToday: day.minus,
    bills: day.bills,
    cancellations: day.cancellations,
    payments: payments.map((p) => ({ ...p, token: tokenLabel(p) })),
    daksh: await dakshCounter(db, date),
    dayClose: close ?? null,
  });
});

/** Refund an online payment through Razorpay (admin only). */
billingRoutes.post("/payments/:id/refund", async (c) => {
  const me = c.get("user");
  if (me.role !== "admin") throw new ApiError(403, "Only the admin can refund payments");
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
  const access = await assertPatientAccess(c, String(r.invoice.patient_id), "billing");
  await auditStmt(c.env.DB, c.get("user").id, "view", "lab_invoice", String(r.invoice.id), { patient: r.invoice.patient_id }).run();
  const { share_token: _t, ...invoice } = r.invoice;
  if (access.hide.includes("contact")) invoice.patient_phone = null;
  return c.json({ ...r, invoice });
});

billingRoutes.get("/lab-invoices/:id/share", requirePermission("patients.view"), async (c) => {
  const r = await loadLabInvoice(c.env.DB, c.req.param("id"));
  if (!r) throw new ApiError(404, "Invoice not found");
  const access = await assertPatientAccess(c, String(r.invoice.patient_id), "billing");
  // Sharing again renews the patient's link (180 days from the last share).
  await c.env.DB.prepare("UPDATE lab_invoices SET shared_at = ? WHERE id = ?").bind(nowIso(), r.invoice.id).run();
  const url = `${c.env.PUBLIC_SITE_URL}/lab-bill?id=${r.invoice.id}&t=${r.invoice.share_token}`;
  const text = `नमस्ते ${String(r.invoice.patient_name).split(" ")[0]}, ${r.store.name} (DSP Neuro Center) का बिल ${r.invoice.number}: ₹${r.invoice.total}\n${url}`;
  const phone = access.hide.includes("contact") ? "" : r.invoice.patient_phone;
  return c.json({ url, text, waUrl: `https://wa.me/${phone}?text=${encodeURIComponent(text)}` });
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
