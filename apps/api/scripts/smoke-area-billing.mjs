#!/usr/bin/env node
/**
 * Billing fixes from the audit: lines locked to the visit, discount rules,
 * separate firms (DSP / Lotus Diagnostic / Daksh Medical Store), UPI/card
 * references, cancel & re-bill, unbilled visits, prepayments, late QR
 * payments, number gaps, Lotus paise, owner reports, day close, admin-only
 * money settings.
 *
 * Visits are put at checkout with SQL (tasks inserted as done) so these checks
 * don't depend on the doctor / department flow.
 */
import { createHmac } from "node:crypto";
import { B, adminSession, check, done, makeUser, sql, today } from "./smoke-lib.mjs";

const admin = await adminSession();
const presets = (await admin.call("GET", "/staff")).data.doctorPresets;
const desk = await makeUser(admin, { name: "BL Desk", username: "bl.desk", phone: "9700002001", role: "staff", staffType: "reception" });
const pharm = await makeUser(admin, { name: "BL Pharma", username: "bl.pharma", phone: "9700002002", role: "staff", staffType: "pharmacy" });
const doc = await makeUser(admin, { name: "Dr BL Manager", username: "bl.doc", role: "doctor", permissions: presets.consultant });

const svc = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
const day = today();
const yesterday = new Date(Date.now() + 5.5 * 3600_000 - 86400_000).toISOString().slice(0, 10);
const fyOf = (d) => {
  const y = Number(d.slice(0, 4));
  const s = Number(d.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(s).slice(2)}-${String(s + 1).slice(2)}`;
};
let phoneN = 300;
let tokenN = 900;
let taskN = 0;
const esc = (s) => String(s).replace(/'/g, "''");
/**
 * A visit at checkout with these done tasks: [{kind, department, status?, amount?, items?, title?, note?}].
 * `service` swaps the booked service (with a token number that can't clash).
 */
async function visit(name, tasks = [], { service, referredBy } = {}) {
  const r = await desk.call("POST", "/appointments", { serviceId: svc.id, date: day, slot: "17:45", patient: { name, phone: `97000${String(phoneN++).padStart(5, "0")}` }, source: "phone", overbook: true });
  if (r.status !== 201) throw new Error(`book ${name}: ${r.status} ${JSON.stringify(r.data)}`);
  const a = r.data.appointment;
  await desk.call("POST", `/visits/${a.id}/arrive`);
  const ts = new Date().toISOString();
  const stmts = tasks.map((t) => {
    const id = `tsk_bl_${++taskN}`;
    t.id = id;
    const items = t.items ? `'${esc(JSON.stringify(t.items))}'` : "NULL";
    const amount = t.amount ?? (t.items ? t.items.reduce((s, i) => s + (i.amount ?? 0), 0) : null);
    return `INSERT INTO tasks (id, appointment_id, patient_id, kind, department, title, status, amount, items, result_note, created_by, created_at, updated_at, done_at)
            VALUES ('${id}', '${a.id}', '${a.patient_id}', '${t.kind}', '${t.department}', '${esc(t.title ?? t.department)}', '${t.status ?? "done"}', ${amount ?? "NULL"}, ${items}, ${t.note ? `'${esc(t.note)}'` : "NULL"}, (SELECT id FROM users WHERE username = 'bl.desk'), '${ts}', '${ts}', '${ts}')`;
  });
  stmts.push(
    `UPDATE appointments SET stage = 'checkout', status = 'in_consultation', sent_to_doctor_at = '${ts}'${service ? `, service_id = '${service}', token_no = ${tokenN++}` : ""}${referredBy ? `, referred_by = '${esc(referredBy)}'` : ""} WHERE id = '${a.id}'`,
  );
  await sql(stmts.join(";\n"));
  return a;
}
const draftOf = async (a, s = desk) => (await s.call("GET", `/visits/${a.id}/bill-draft`)).data;
const total = (items) => items.reduce((s, i) => s + i.amount, 0);
let r;

// Payment settings as the earlier smoke left them, put back at the end for the other area checks.
const paymentsBefore = (await admin.call("GET", "/settings")).data.payments;

// ─── B15: money settings, refunds and bill cancel are admin-only ──────────
{
  r = await admin.call("PUT", "/settings/payments", { upiId: "dspneuro@okhdfcbank", upiName: "DSP Neuro Center", razorpayQr: true, dakshUpiId: "dakshmed@okicici", dakshUpiName: "Daksh Medical Store", lotusUpiId: "", lotusUpiName: "" });
  check("B15 admin saves payments with Daksh's own UPI ID", r.status === 200 && r.data.value.dakshUpiId === "dakshmed@okicici", r.data);
  r = await doc.call("PUT", "/settings/payments", { upiId: "thief@okaxis", upiName: "Someone", razorpayQr: false });
  check("B15 a doctor with settings.manage can't change UPI IDs", r.status === 403, r.data);
  r = await admin.call("PUT", "/settings/billing", { discountCapPct: 10, pharmacyDiscountCapPct: 20, requireUtr: true, returnDays: 7 });
  check("B2 admin saves billing rules", r.status === 200, r.data);
  r = await doc.call("PUT", "/settings/billing", { discountCapPct: 100, pharmacyDiscountCapPct: 100, requireUtr: false, returnDays: 90 });
  check("B15 a doctor can't change billing rules", r.status === 403, r.data);
  const st = (await desk.call("GET", "/settings")).data;
  check("B2 GET /settings returns the billing rules", st.billing?.discountCapPct === 10 && st.billing.requireUtr === true && st.billing.returnDays === 7, st.billing);
}

// ─── B3d: per-firm UPI for counter QRs ────────────────────────────────────
{
  const po = (await pharm.call("GET", "/collect/options?purpose=pharmacy")).data;
  check("B3d pharmacy counter shows Daksh's UPI ID", po.upiId === "dakshmed@okicici" && po.firm === "daksh", po);
  r = await pharm.call("POST", "/collect", { purpose: "pharmacy", amount: 120, method: "upi_own", note: "Pharmacy" });
  check("B3d pharmacy UPI QR pays Daksh Medical Store", r.status === 201 && r.data.firm === "daksh" && r.data.upiUrl.includes("pa=dakshmed%40okicici"), r.data);
  await pharm.call("POST", `/collect/${r.data.id}/cancel`);
  const vo = (await desk.call("GET", "/collect/options")).data;
  check("B3d visit QR pays the clinic (DSP)", vo.upiId === "dspneuro@okhdfcbank" && vo.firm === "dsp", vo);
}

// ─── B1, B2, B3, B4, B7, B11: the main bill ───────────────────────────────
const settleBefore = (await admin.call("GET", `/reports/settlement?from=${day}&to=${day}`)).data;
// Validity reminder on, to see that billing schedules it (turned back off below).
const reminders = (await admin.call("GET", "/settings")).data.reminders;
await admin.call("PUT", "/settings/reminders", { ...reminders, validityReminderEnabled: true, validityDays: 7 });
const v1 = await visit(
  "BL Main Patient",
  [
    { kind: "test", department: "xray", items: [{ testId: "tst_x_ray_chest_pa", name: "X-ray Chest PA", amount: 400 }] },
    // Sample taken, report later: still charged now.
    { kind: "test", department: "pathology", status: "awaiting_report", items: [{ testId: "tst_cbc", name: "CBC", amount: 300 }, { testId: "tst_rbs", name: "RBS", amount: 101 }] },
    { kind: "test", department: "physio", title: "Physiotherapy", amount: 300 },
    { kind: "pharmacy", department: "pharmacy", title: "Pharmacy", amount: 250 },
  ],
  { referredBy: "Dr Outside Referrer" },
);
const d1 = await draftOf(v1);
const line = (pred) => d1.items.find(pred);
check("B7 draft includes a test waiting for its report", d1.items.some((i) => i.label === "CBC" && i.source === "test" && i.testId === "tst_cbc"), d1.items);
check("B1 draft lines carry keys", d1.items.length === 6 && d1.items.every((i) => i.key), d1.items);
check("B2 draft tells the counter the discount cap", d1.rules?.discountCapPct === 10 && d1.rules.requireUtr === true, d1.rules);
{
  const xray = line((i) => i.label === "X-ray Chest PA");
  const physio = line((i) => i.label === "Physiotherapy");
  const base = { cash: total(d1.items) };
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: d1.items.map((i) => (i === xray ? { ...i, amount: 350 } : i)), cash: total(d1.items) - 50 });
  check("B1 changing a visit line's amount needs a reason", r.status === 422 && /reason/i.test(r.data.error), r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: d1.items.filter((i) => i !== physio), cash: total(d1.items) - 300 });
  check("B1 removing a visit line needs a reason", r.status === 422 && /reason/i.test(r.data.error), r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: d1.items.map((i) => (i === physio ? { ...i, source: "extra" } : i)), ...base });
  check("B1 a visit line can't change its kind", r.status === 422, r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: [...d1.items, { label: "Fake MRI", amount: 100, source: "test" }], cash: total(d1.items) + 100 });
  check("B1 a manual test line needs a test from the list", r.status === 422, r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: [...d1.items, { label: "Fake MRI", amount: 100, source: "test", testId: "tst_nope" }], cash: total(d1.items) + 100 });
  check("B1 a manual test line with an unknown test is refused", r.status === 422, r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: [...d1.items, { label: "Dr Friend", amount: 100, source: "consult" }], cash: total(d1.items) + 100 });
  check("B1 a manual line can't claim to be a consult", r.status === 422, r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: d1.items, discount: 100, cash: total(d1.items) - 100 });
  check("B2 a discount needs a reason", r.status === 422 && /reason/i.test(r.data.error), r.data);
  // Subtotal 2051 of which 250 medicines: discount base 1801, 10% cap = 180.
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: d1.items, discount: 200, discountReason: "Poor patient", cash: total(d1.items) - 200 });
  check("B2 reception can't go over the discount cap", r.status === 403 && /admin/i.test(r.data.error), r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: d1.items, discount: 1900, discountReason: "Too much", cash: total(d1.items) - 1900 });
  check("B2 medicines are left out of the discount base", r.status === 422 && /Medicines/.test(r.data.error), r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: d1.items, upi: total(d1.items) });
  check("B4 UPI needs a UTR", r.status === 422 && /UTR/.test(r.data.error), r.data);
  r = await desk.call("POST", `/visits/${v1.id}/bill`, { items: d1.items, card: total(d1.items) });
  check("B4 card needs the slip number", r.status === 422 && /card slip/i.test(r.data.error), r.data);

  // The bill: X-ray 400 → 350 and physio removed (with reasons), an extra dressing and Vitamin D added.
  const items = [...d1.items.filter((i) => i !== physio).map((i) => (i === xray ? { ...i, amount: 350 } : i)), { label: "Dressing", amount: 50 }, { label: "Vitamin D", amount: 900, source: "test", testId: "tst_vitamin_d" }];
  const sub = total(items); // 700 + 350 + 300 + 101 + 250 + 50 + 900 = 2651
  const body = {
    items,
    adjustments: [
      { key: xray.key, newAmount: 350, reason: "Repeat view not needed" },
      { key: physio.key, removed: true, reason: "Physio session not done" },
    ],
    discount: 150,
    discountReason: "Senior citizen",
    cash: 1000,
    upi: sub - 150 - 1000,
    payRef: "UTR 9988 7766 5544",
  };
  r = await desk.call("POST", `/visits/${v1.id}/bill`, body);
  check("B1 bill saved with reasons for the changed lines", r.status === 201 && r.data.total === 2501 && /^LD\//.test(r.data.labNumber ?? ""), r.data);
  const bill1 = r.data;
  const b = (await desk.call("GET", `/bills/${bill1.id}`)).data;
  check("B1 changes from the draft are stored on the bill", b.bill.adjustments.length === 2 && b.bill.adjustments.some((x) => x.to === null && x.reason === "Physio session not done") && b.bill.adjustments.some((x) => x.from === 400 && x.to === 350), b.bill.adjustments);
  check("B2 discount reason is stored", b.bill.discount_reason === "Senior citizen", b.bill);
  check("B1 lines keep the server's labels and departments", b.bill.items.find((i) => i.label === "Dressing")?.source === "extra" && b.bill.items.find((i) => i.testId === "tst_vitamin_d")?.dept === "pathology", b.bill.items);
  // Clinic 750 − 47, Lotus 1651 − 103, Daksh 250 (no discount on medicines).
  check("B3a receipt splits DSP, Lotus Diagnostic and Daksh Medical Store", b.firms?.clinic.total === 703 && b.firms.lotus.total === 1548 && b.firms.lotus.number === bill1.labNumber && b.firms.daksh.total === 250, b.firms);
  check("B4 UTR stored without spaces", b.bill.pay_ref === "UTR998877665544", b.bill.pay_ref);
  const li = (await desk.call("GET", `/lab-invoices/${bill1.labInvoiceId}`)).data.invoice;
  check("B3c Lotus invoice 'Referred by' is the outside doctor", li.doctor_name === "Dr Outside Referrer", li.doctor_name);
  check("B3b Lotus invoice carries only its own amount, not the visit's payment modes", li.total === 1548 && li.cash === undefined && li.upi === undefined && li.bill_number === bill1.number, li);
  const nets = Math.round(li.lines.reduce((s, l) => s + l.net, 0) * 100) / 100;
  const parts = Math.round(li.lines.reduce((s, l) => s + l.taxable + l.cgst + l.sgst, 0) * 100) / 100;
  check("B11 Lotus line nets add up to the invoice total exactly", nets === 1548 && parts === 1548 && li.discount === 103, { nets, parts, lines: li.lines });
  const t = await sql(`SELECT status FROM tasks WHERE id = '${d1.items.find((i) => i.label === "CBC").key.split(":")[1]}'`);
  check("B7 a task waiting for its report stays open after the bill", t[0]?.status === "awaiting_report", t);
  const settle = (await admin.call("GET", `/reports/settlement?from=${day}&to=${day}`)).data;
  check("B3e settlement: Lotus and Daksh amounts DSP collected for them", settle.lotus.net - settleBefore.lotus.net === 1548 && settle.daksh.net - settleBefore.daksh.net === 250 && settle.lotus.documents.some((x) => x.number === bill1.labNumber), { before: settleBefore.lotus.net, after: settle.lotus.net, daksh: settle.daksh.net });

  // B4: the same UTR (or its last digits) can't be used twice.
  const v2 = await visit("BL Reuse UTR");
  const d2 = await draftOf(v2);
  r = await desk.call("POST", `/visits/${v2.id}/bill`, { items: d2.items, upi: total(d2.items), payRef: "887766 5544" });
  check("B4 a UTR already used on a bill is refused", r.status === 409 && /already used/.test(r.data.error), r.data);
  r = await desk.call("POST", `/visits/${v2.id}/bill`, { items: d2.items, card: total(d2.items), payRef: "AP4417" });
  check("B4 card with slip number accepted", r.status === 201, r.data);
  const rec = (await admin.call("GET", `/reports/reconciliation?date=${day}`)).data;
  check("B4 UPI / card check lists bills with references", rec.bills.some((x) => x.number === bill1.number && x.pay_ref === "UTR998877665544") && rec.bills.some((x) => x.card > 0 && x.pay_ref === "AP4417"), rec.bills.map((x) => [x.number, x.pay_ref]));
}

// ─── B7: cancelled visits, diagnostics bookings, tests-only ───────────────
{
  const vc = await visit("BL Cancelled Visit");
  await sql(`UPDATE appointments SET status = 'cancelled' WHERE id = '${vc.id}'`);
  const dc = await draftOf(vc);
  r = await desk.call("POST", `/visits/${vc.id}/bill`, { items: dc.items, cash: total(dc.items) });
  check("B7 a cancelled visit can't be billed", r.status === 409, r.data);

  await sql("UPDATE services SET fee = 500 WHERE id = 'svc_xray'");
  const vx = await visit("BL Xray Booked", [{ kind: "test", department: "xray", items: [{ testId: "tst_x_ray_chest_pa", name: "X-ray Chest PA", amount: 450 }] }], { service: "svc_xray" });
  const dx = await draftOf(vx);
  check("B7 a booked X-ray is not charged twice (service line dropped when the test is entered)", dx.items.length === 1 && dx.items[0].amount === 450 && dx.items[0].source === "test", dx.items);
  const vx2 = await visit("BL Xray Only Fee", [], { service: "svc_xray" });
  const dx2 = await draftOf(vx2);
  check("B7 a booked X-ray with no test entered is charged its fee on Lotus", dx2.items.length === 1 && dx2.items[0].amount === 500 && dx2.items[0].source === "lab", dx2.items);
  await sql("UPDATE services SET fee = NULL WHERE id = 'svc_xray'");
  const vt = await visit("BL Tests Only", [{ kind: "test", department: "pathology", items: [{ testId: "tst_cbc", name: "CBC", amount: 300 }] }], { service: "svc_tests" });
  const dt = await draftOf(vt);
  check("B7 tests-only visit: no ₹0 service line", dt.items.length === 1 && dt.items[0].label === "CBC", dt.items);
  r = await desk.call("POST", `/visits/${vt.id}/bill`, { items: dt.items, cash: 300 });
  check("B7 tests-only visit billed", r.status === 201 && r.data.labNumber, r.data);
  const rem = await sql(`SELECT COUNT(*) AS n FROM notifications WHERE appointment_id = '${v1.id}' AND kind = 'validity_ending'`);
  check("B7 billing schedules the validity reminder", rem[0].n === 1, rem);
  await admin.call("PUT", "/settings/reminders", reminders);
}

// ─── B8: online prepayment ────────────────────────────────────────────────
{
  const vp = await visit("BL Prepaid");
  const ts = new Date().toISOString();
  await sql(`INSERT INTO payments (id, appointment_id, patient_id, provider, order_id, payment_id, amount, status, method, created_at, paid_at, updated_at) VALUES ('pay_bl_1', '${vp.id}', '${vp.patient_id}', 'razorpay', 'order_bl_1', 'pay_bl_mock1', 900, 'paid', 'upi', '${ts}', '${ts}', '${ts}')`);
  const dp = await draftOf(vp);
  check("B8 draft shows the prepayment", dp.prepaid === 900, dp);
  r = await desk.call("POST", `/visits/${vp.id}/bill`, { items: dp.items, cash: 700 });
  check("B8 the online prepayment must be used", r.status === 422 && /online/.test(r.data.error), r.data);
  r = await desk.call("POST", `/visits/${vp.id}/bill`, { items: dp.items, refundPrepaid: true, cash: 700 });
  check("B8 only the admin can mark the prepayment for refund", r.status === 403, r.data);
  r = await desk.call("POST", `/visits/${vp.id}/bill`, { items: dp.items, online: 700 });
  check("B8 bill uses the prepayment (up to the bill)", r.status === 201, r.data);
  const un = (await admin.call("GET", `/reports/unbilled?from=${day}&to=${day}`)).data;
  check("B8 extra prepayment shows as unapplied", un.prepaid.some((p) => p.id === "pay_bl_1" && p.unapplied === 200), un.prepaid);

  const vq = await visit("BL Prepaid Refund");
  await sql(`INSERT INTO payments (id, appointment_id, patient_id, provider, order_id, payment_id, amount, status, method, created_at, paid_at, updated_at) VALUES ('pay_bl_2', '${vq.id}', '${vq.patient_id}', 'razorpay', 'order_bl_2', 'pay_bl_mock2', 700, 'paid', 'upi', '${ts}', '${ts}', '${ts}')`);
  const dq = await draftOf(vq);
  r = await admin.call("POST", `/visits/${vq.id}/bill`, { items: dq.items, refundPrepaid: true, cash: 700 });
  const ps = await sql("SELECT status FROM payments WHERE id = 'pay_bl_2'");
  check("B8 admin can bill in cash and mark the prepayment for refund", r.status === 201 && ps[0].status === "refund_due", { r: r.data, ps });
}

// ─── B5: cancel & re-bill, QR reusable ────────────────────────────────────
{
  const v = await visit("BL Rebill");
  const d = await draftOf(v);
  const amt = total(d.items);
  r = await desk.call("POST", "/collect", { purpose: "visit", refId: v.id, amount: amt, method: "upi_own", note: "BL Rebill" });
  const col = r.data.id;
  r = await desk.call("POST", `/collect/${col}/confirm`, { utr: "12" });
  check("B4 UPI QR 'Received' needs at least 6 digits of the UTR", r.status === 422, r.data);
  r = await desk.call("POST", `/collect/${col}/confirm`, { utr: "998877665544" });
  check("B4 UPI QR refuses a UTR already used on a bill", r.status === 409, r.data);
  r = await desk.call("POST", `/collect/${col}/confirm`, { utr: "556677" });
  check("B4 UPI QR confirmed with UTR", r.status === 200, r.data);
  r = await desk.call("POST", `/visits/${v.id}/bill`, { items: d.items, upi: amt, collectId: col });
  check("B5 bill paid by the QR", r.status === 201, r.data);
  const first = r.data;
  r = await desk.call("POST", `/bills/${first.id}/cancel`, { reason: "Wrong patient" });
  check("B5 reception can't cancel a bill", r.status === 403, r.data);
  r = await doc.call("POST", `/bills/${first.id}/cancel`, { reason: "Wrong patient" });
  check("B5 a doctor with settings.manage can't cancel a bill", r.status === 403, r.data);
  r = await admin.call("POST", `/bills/${first.id}/cancel`, { reason: "Wrong amount entered" });
  check("B5 admin cancels the bill; QR payment released", r.status === 200 && r.data.qrReleased === true, r.data);
  const ap = await sql(`SELECT status, stage FROM appointments WHERE id = '${v.id}'`);
  check("B5 visit reopens at checkout", ap[0].stage === "checkout" && ap[0].status === "in_consultation", ap);
  const q = await sql(`SELECT status, used_by FROM collect_requests WHERE id = '${col}'`);
  check("B5 QR payment is usable again", q[0].status === "paid" && q[0].used_by === null, q);
  const d2 = await draftOf(v);
  check("B5 re-bill draft shows the cancelled bill", d2.cancelledBill?.number === first.number && d2.items?.length === d.items.length, d2);
  r = await desk.call("POST", `/visits/${v.id}/bill`, { items: d2.items, upi: amt, collectId: col });
  check("B5 re-bill uses the same QR payment", r.status === 201 && r.data.number !== first.number, r.data);
  r = await admin.call("POST", `/bills/${first.id}/cancel`, { reason: "Again" });
  check("B5 a cancelled bill can't be cancelled twice", r.status === 409, r.data);
  r = await doc.call("POST", "/payments/pay_bl_2/refund", {});
  check("B15 a doctor can't refund an online payment", r.status === 403, r.data);

  // Cancelled on a later day: counts on its own day, minus on the day it was cancelled.
  const vl = await visit("BL Cancel Later");
  const dl = await draftOf(vl);
  r = await desk.call("POST", `/visits/${vl.id}/bill`, { items: dl.items, cash: total(dl.items) });
  const late = r.data;
  await sql(`UPDATE bills SET date = '${yesterday}' WHERE id = '${late.id}'`);
  await admin.call("POST", `/bills/${late.id}/cancel`, { reason: "Patient complaint, refunded" });
  const cToday = (await admin.call("GET", `/reports/collections?date=${day}`)).data;
  const cYest = (await admin.call("GET", `/reports/collections?date=${yesterday}`)).data;
  check("B5 cancellation shows as a minus on the day it happened", cToday.cancellations.some((x) => x.id === late.id) && cToday.cancelledToday.total >= late.total, cToday.cancelledToday);
  check("B5 the original day's total is unchanged, marked cancelled later", cYest.bills.some((x) => x.id === late.id && x.cancelled_later === day) && cYest.totals.total >= late.total, cYest.bills.map((x) => [x.number, x.cancelled_later]));
}

// ─── B6: unbilled visits ──────────────────────────────────────────────────
{
  const vu = await visit("BL Left Unpaid", [{ kind: "pharmacy", department: "pharmacy", amount: 180 }]);
  await sql(`UPDATE appointments SET status = 'completed', stage = 'done' WHERE id = '${vu.id}'`);
  const vf = await visit("BL Forced", [{ kind: "test", department: "physio", amount: 300 }]);
  const fc = await admin.call("POST", `/visits/${vf.id}/complete`, { force: true, reason: "Physio given free, owner approved" });
  const un = (await admin.call("GET", `/reports/unbilled?from=${day}&to=${day}`)).data;
  check("B6 completed visit with charges and no bill is listed", un.visits.some((x) => x.id === vu.id && x.charges === 180), un.visits.map((x) => [x.patient_name, x.charges]));
  check("B6 visit closed without a bill is listed with who did it", fc.status === 200 && un.forced.some((x) => x.id === vf.id && !x.billed && x.user_name) && un.visits.some((x) => x.id === vf.id), { fc: fc.data, forced: un.forced });
}

// ─── B9: Razorpay QR paid late ────────────────────────────────────────────
{
  const v = await visit("BL Late QR");
  const d = await draftOf(v);
  r = await desk.call("POST", "/collect", { purpose: "visit", refId: v.id, amount: total(d.items), method: "razorpay_qr", note: "BL Late QR" });
  check("B9 Razorpay QR made", r.status === 201, r.data);
  const rq = r.data.id;
  r = await desk.call("POST", `/collect/${rq}/cancel`);
  check("B9 cancelling a QR that was paid marks it paid instead", r.data.status === "paid", r.data);
  // Another one: closed by staff, then Razorpay reports a payment.
  r = await desk.call("POST", "/collect", { purpose: "visit", refId: v.id, amount: 55, method: "razorpay_qr", note: "BL Orphan" });
  const oq = r.data.id;
  await sql(`UPDATE collect_requests SET status = 'cancelled' WHERE id = '${oq}'`);
  const prov = (await sql(`SELECT provider_id FROM collect_requests WHERE id = '${oq}'`))[0].provider_id;
  const hook = JSON.stringify({ event: "qr_code.credited", payload: { qr_code: { entity: { id: prov } }, payment: { entity: { id: "pay_bl_orphan" } } } });
  const wh = await fetch(`${B}/razorpay/webhook`, { method: "POST", body: hook, headers: { "X-Razorpay-Signature": createHmac("sha256", "mock_webhook_secret").update(hook).digest("hex") } });
  const oqRow = (await sql(`SELECT status, payment_id FROM collect_requests WHERE id = '${oq}'`))[0];
  check("B9 payment after the QR was closed becomes paid_orphan", wh.status === 200 && oqRow.status === "paid_orphan" && oqRow.payment_id === "pay_bl_orphan", oqRow);
  const rec = (await admin.call("GET", `/reports/reconciliation?date=${day}`)).data;
  check("B9 UPI / card check lists orphaned and unused QR payments", rec.attention.some((x) => x.id === oq && x.status === "paid_orphan") && rec.attention.some((x) => x.id === rq && x.status === "paid"), rec.attention.map((x) => [x.id, x.status]));
  r = await desk.call("POST", `/collect/${oq}/refund`, { reason: "Paid after closing" });
  check("B9 reception can't refund a QR payment", r.status === 403, r.data);
  r = await admin.call("POST", `/collect/${oq}/refund`, { reason: "Paid after closing" });
  const rf = (await sql(`SELECT status, refund_id FROM collect_requests WHERE id = '${oq}'`))[0];
  check("B9 admin refunds an orphaned QR payment through Razorpay", r.status === 200 && rf.status === "refunded" && /^rfnd_mock_/.test(rf.refund_id ?? ""), { r: r.data, rf });
  r = await desk.call("POST", `/visits/${v.id}/bill`, { items: d.items, upi: total(d.items), collectId: rq });
  check("B9 the QR paid at the last moment still pays the bill", r.status === 201, r.data);
}

// ─── B10: number gaps and the GST document summary ────────────────────────
{
  const v = await visit("BL Number Gap", [{ kind: "test", department: "pathology", items: [{ testId: "tst_cbc", name: "CBC", amount: 250 }] }]);
  const d = await draftOf(v);
  // Make the next LD number one that already exists, so the save fails after the numbers were taken.
  const ctr = `ld_${fyOf(day)}`;
  await sql(`UPDATE counters SET value = value - 1 WHERE name = '${ctr}'`);
  const before = (await sql(`SELECT value FROM counters WHERE name = 'bill_${fyOf(day)}'`))[0].value;
  r = await desk.call("POST", `/visits/${v.id}/bill`, { items: d.items, cash: total(d.items) });
  const lost = `DSP/${fyOf(day)}/${String(before + 1).padStart(4, "0")}`;
  const voids = await sql(`SELECT series, number FROM number_voids WHERE number = '${lost}'`);
  check("B10 a failed save records the DSP number it took as voided", r.status >= 500 && voids.length === 1 && voids[0].series === "DSP", { r: r.status, voids, lost });
  const billed = await sql(`SELECT COUNT(*) AS n FROM bills WHERE appointment_id = '${v.id}'`);
  check("B10 nothing half-saved", billed[0].n === 0, billed);
  r = await desk.call("POST", `/visits/${v.id}/bill`, { items: d.items, cash: total(d.items) });
  check("B10 the next try saves", r.status === 201, r.data);
  // From yesterday: the bill moved to yesterday above is in this series too.
  const docs = (await admin.call("GET", `/reports/documents?from=${yesterday}&to=${day}`)).data;
  const dsp = docs.series.find((s) => s.series === "DSP");
  check("B10 document summary: DSP series with the voided number and no unexplained gap", dsp && dsp.voided.includes(lost) && dsp.missing === 0 && dsp.cancelled >= 2, dsp);
  check("B10 document summary has the Lotus series", docs.series.some((s) => s.series === "LD" && s.issued >= 2), docs.series.map((s) => [s.series, s.prefix, s.issued]));
}

// ─── B12, B13: owner's reports ────────────────────────────────────────────
{
  const bz = (await admin.call("GET", `/reports/business?from=${day}&to=${day}`)).data;
  check("B12 business report by firm from live bills", bz.byFirm?.length === 3 && bz.byFirm.find((f) => f.firm === "lotus").total >= 1548 && bz.revenue.total > 0, bz.byFirm);
  check("B12 discounts by user, with reasons", bz.discountsByUser.some((u) => u.name === "BL Desk" && u.list.some((x) => x.reason === "Senior citizen")), bz.discountsByUser);
  check("B12 departments and cancellations", bz.byDepartment.some((x) => x.key === "pathology") && bz.cancellations.length >= 2, { d: bz.byDepartment.map((x) => x.key), c: bz.cancellations.length });
  check("B12 Lotus GST summary (exempt)", bz.lotusGst.some((x) => x.sac === "9993" && x.gstRate === 0 && x.type.startsWith("Exempt")), bz.lotusGst);
  const login = await fetch(`${B}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "dsp-portal" }, body: JSON.stringify({ username: process.env.ADMIN_USER ?? "smokeadmin", password: "Clinic2026pass" }) });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const csv = await fetch(`${B}/reports/business/lotus.csv?from=${day}&to=${day}`, { headers: { "X-Requested-With": "dsp-portal", Cookie: cookie } });
  const text = await csv.text();
  check("B12 Lotus GST summary downloads as CSV", csv.status === 200 && /text\/csv/.test(csv.headers.get("content-type") ?? "") && text.startsWith("Month,Type,Place of supply,SAC") && text.includes("05-Uttarakhand"), text.slice(0, 200));
  const sum = (await admin.call("GET", `/reports/summary?from=${day}&to=${day}`)).data;
  check("B12 summary revenue comes from bills", sum.revenue?.total > 0 && sum.revenue.bills > 0, sum.revenue);
}

// ─── B14: day close ───────────────────────────────────────────────────────
{
  const v = await visit("BL After Close");
  const d = await draftOf(v);
  const coll = (await admin.call("GET", `/reports/collections?date=${day}`)).data;
  r = await desk.call("POST", "/reports/day-close", { date: day, counter: "reception", openingCash: 500, countedCash: 400, note: "Short by 100+" });
  const expected = 500 + coll.gross.cash - coll.cancelledToday.cash;
  check("B14 reception closes the day: expected cash and variance", r.status === 201 && r.data.expected === expected && r.data.variance === 400 - expected, { r: r.data, expected });
  r = await desk.call("POST", "/reports/day-close", { date: day, counter: "reception", openingCash: 500, countedCash: 400 });
  check("B14 only the admin can close a day again", r.status === 409, r.data);
  r = await desk.call("POST", `/visits/${v.id}/bill`, { items: d.items, cash: total(d.items) });
  check("B14 new bills are refused once the day is closed", r.status === 409 && /Day closed/.test(r.data.error), r.data);
  const c2 = (await admin.call("GET", `/reports/collections?date=${day}`)).data;
  check("B14 collections show the close and the Daksh counter block", c2.dayClose?.counted_cash === 400 && c2.daksh && typeof c2.daksh.net === "number", { close: c2.dayClose, daksh: c2.daksh });
  r = await desk.call("DELETE", `/reports/day-close?date=${day}`);
  check("B14 reception can't reopen a day", r.status === 403, r.data);
  r = await admin.call("DELETE", `/reports/day-close?date=${day}`);
  check("B14 admin reopens the day", r.status === 200, r.data);
  r = await desk.call("POST", `/visits/${v.id}/bill`, { items: d.items, cash: total(d.items) });
  check("B14 billing works again after reopening", r.status === 201, r.data);
}

await admin.call("PUT", "/settings/payments", paymentsBefore);
done("billing");
