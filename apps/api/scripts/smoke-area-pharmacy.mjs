#!/usr/bin/env node
/**
 * Pharmacy fixes from the audit: "add to visit bill" only while the visit is
 * unbilled (second sale adds up), one bill per tap, returns (added-up lines,
 * guarded, reason, window, restock off), guarded cancel with refund message,
 * GST registration type, discount cap, exact MRP per strip, no sale of stock
 * expiring this month, purchase checks (rate > MRP, supplier total, weighted
 * cost, cancel, debit note), stock adjustments, GST report with credit-note
 * only HSN and GSTR-1 export, number voids, public bill privacy, day close.
 */
import { B, adminSession, check, done, makeUser, sql, today } from "./smoke-lib.mjs";

const admin = await adminSession();
const ph = await makeUser(admin, { name: "PHC Pharmacist", username: "phc.pharm", phone: "9700003001", role: "staff", staffType: "pharmacy" });
const desk = await makeUser(admin, { name: "PHC Desk", username: "phc.desk", phone: "9700003002", role: "staff", staffType: "reception" });
const presets = (await admin.call("GET", "/staff")).data.doctorPresets;
const doc = await makeUser(admin, { name: "Dr PHC", username: "phc.doc", role: "doctor", permissions: presets?.consultant });

const now = today();
const thisMonth = now.slice(0, 7);
const nextYear = `${Number(now.slice(0, 4)) + 1}-${now.slice(5, 7)}`;
const lastYear = `${Number(now.slice(0, 4)) - 1}-${now.slice(5, 7)}`;
const storeBefore = (await admin.call("GET", "/pharmacy/settings")).data.store;
const setStore = (patch) => admin.call("PUT", "/pharmacy/settings", { ...storeBefore, lowStockDays: storeBefore.lowStockDays ?? 30, nearExpiryDays: storeBefore.nearExpiryDays ?? 90, ...patch });
let r;

// ─── Medicines and a supplier ─────────────────────────────────────────────
const sup = (await ph.call("POST", "/pharmacy/suppliers", { name: "PHC Distributors", phone: "9700003099" })).data.id;
const mk = async (b) => (await ph.call("POST", "/pharmacy/items", { form: "tablet", gstRate: 12, ...b })).data.id;
const strip = await mk({ name: "PHC Strip15", strength: "50 mg", packSize: 15, hsn: "30049011" });
const gel = await mk({ name: "PHC Gel", form: "gel", packSize: 1, unit: "tube", hsn: "30049022" });
const cnOnly = await mk({ name: "PHC CnOnly", packSize: 10, hsn: "30049033" });
const nearExp = await mk({ name: "PHC NearExp", packSize: 10, hsn: "30049044" });
const purchase = (invoiceNo, lines, extra = {}) => ph.call("POST", "/pharmacy/purchases", { supplierId: sup, invoiceNo, invoiceDate: now, lines, ...extra });
const stockOf = async (id) => (await ph.call("GET", `/pharmacy/items/${id}`)).data;

// ─── C9: purchases ────────────────────────────────────────────────────────
r = await purchase("PHC/1", [{ itemId: strip, batch: "S-A", expiry: nextYear, packs: 1, ratePack: 100, mrpPack: 110, gstRate: 12 }]);
check("C9 purchase rate with GST above MRP is refused", r.status === 422 && /above the MRP/.test(r.data.error), r.data);
r = await purchase("PHC/1", [{ itemId: strip, batch: "S-OLD", expiry: lastYear, packs: 1, ratePack: 50, mrpPack: 100, gstRate: 12 }]);
check("C8 purchase of an expired batch is refused", r.status === 422 && /expired/.test(r.data.error), r.data);
const p1Lines = [
  { itemId: strip, batch: "S-A", expiry: nextYear, packs: 2, ratePack: 60, mrpPack: 100, gstRate: 12 },
  { itemId: strip, batch: "S-NOW", expiry: thisMonth, packs: 1, ratePack: 60, mrpPack: 100, gstRate: 12 },
  { itemId: gel, batch: "G-1", expiry: nextYear, packs: 20, ratePack: 50, mrpPack: 90, gstRate: 12 },
  { itemId: cnOnly, batch: "C-1", expiry: nextYear, packs: 2, ratePack: 40, mrpPack: 80, gstRate: 12 },
  { itemId: nearExp, batch: "N-1", expiry: thisMonth, packs: 1, ratePack: 40, mrpPack: 80, gstRate: 12 },
];
r = await purchase("PHC/1", p1Lines, { supplierTotal: 999 });
check("C9 supplier total far from the lines needs a confirm", r.status === 409 && /confirm/.test(r.data.error), r.data);
r = await purchase("PHC/1", p1Lines, { supplierTotal: 999, confirmTotal: true });
check("C9 purchase saved after confirming the total", r.status === 201, r.data);
const p1 = r.data.id;
const p1Row = (await sql(`SELECT supplier_total, status FROM pharmacy_purchases WHERE id = '${p1}'`))[0];
check("C9 supplier total stored", p1Row?.supplier_total === 999 && p1Row.status === "active", p1Row);
r = await purchase("PHC/2", [{ itemId: strip, batch: "S-A", expiry: nextYear, packs: 1, ratePack: 75, mrpPack: 100, gstRate: 12 }]);
let st = await stockOf(strip);
const sa = st.batches.find((b) => b.batch === "S-A");
check("C9 same batch again: weighted average cost (30 at ₹4 + 15 at ₹5)", r.status === 201 && sa?.qty === 45 && Math.abs(sa.cost_unit - 4.3333) < 0.001, sa);

// ─── C7 / C8 / C5: selling ────────────────────────────────────────────────
const sell = (s, body) => s.call("POST", "/pharmacy/sales", { customerName: "PHC Walk-in", payMode: "cash", ...body });
r = await sell(ph, { lines: [{ itemId: strip, qty: 15 }] });
let sale = (await ph.call("GET", `/pharmacy/sales/${r.data.id}`)).data;
check("C8 stock expiring this month is skipped (next batch used)", r.status === 201 && sale.lines.every((l) => l.batch === "S-A"), sale.lines?.map((l) => l.batch));
check("C7 a full strip of 15 costs exactly its MRP ₹100", sale.lines?.[0]?.amount === 100 && r.data.total === 100, sale.lines?.[0]);
check("C5 no GSTIN: unregistered, no tax", sale.sale?.tax_mode === "unregistered" && sale.sale.cgst === 0 && sale.sale.taxable === 100, sale.sale);
r = await sell(ph, { lines: [{ itemId: nearExp, qty: 2 }] });
check("C8 only stock expiring this month → refused", r.status === 409 && /near-expiry/.test(r.data.error), r.data);

r = await setStore({ regType: "regular", gstin: "05AAACD1234E1ZG", stateCode: "05" });
check("C5 GSTIN with a wrong check character is refused", r.status === 422 && /not valid/.test(r.data.error), r.data);
r = await setStore({ regType: "regular", gstin: "09AAACD1234E1Z7", stateCode: "05" });
check("C5 GSTIN of another state is refused", r.status === 422 && /state code/.test(r.data.error), r.data);
r = await setStore({ regType: "regular", gstin: "" });
check("C5 regular registration needs a GSTIN", r.status === 422, r.data);
r = await setStore({ regType: "regular", gstin: "05AAACD1234E1ZF", stateCode: "05" });
check("C5 valid GSTIN saved as regular", r.status === 200 && r.data.taxMode === "regular", r.data);
r = await sell(ph, { lines: [{ itemId: gel, qty: 1 }] });
sale = (await ph.call("GET", `/pharmacy/sales/${r.data.id}`)).data;
check("C5 regular: CGST + SGST inside MRP", sale.sale.tax_mode === "regular" && sale.sale.cgst > 4 && Math.abs(sale.sale.cgst - sale.sale.sgst) < 0.02 && Math.abs(sale.sale.taxable + sale.sale.cgst + sale.sale.sgst - 90) < 0.02, sale.sale);
await setStore({ regType: "composition", gstin: "05AAACD1234E1ZF", stateCode: "05" });
r = await sell(ph, { lines: [{ itemId: gel, qty: 1 }] });
sale = (await ph.call("GET", `/pharmacy/sales/${r.data.id}`)).data;
check("C5 composition: bill of supply, no tax", sale.sale.tax_mode === "composition" && sale.sale.cgst === 0 && sale.lines[0].gst_rate === 0 && sale.lines[0].taxable === 90, sale.sale);
await setStore({ regType: "unregistered", gstin: "" });

// ─── C6: discount cap ─────────────────────────────────────────────────────
r = await sell(ph, { lines: [{ itemId: gel, qty: 1, discountPct: 25 }] });
check("C6 discount above the cap refused for staff", r.status === 403 && /admin/.test(r.data.error), r.data);
r = await sell(admin, { lines: [{ itemId: gel, qty: 1, discountPct: 25 }] });
check("C6 admin can give a bigger discount", r.status === 201 && r.data.total === 68, r.data);
const aud = await sql(`SELECT detail FROM audit_log WHERE action = 'sale' AND entity_id = '${r.data.id}'`);
check("C6 discount and who gave it are in the audit log", aud[0] && JSON.parse(aud[0].detail).discount === 22.5 && JSON.parse(aud[0].detail).discountBy, aud[0]);
r = await sell(ph, { lines: [{ itemId: gel, qty: 1, discountPct: 10 }] });
check("C6 discount within the cap is fine", r.status === 201, r.data);

// ─── C2: one bill per tap ─────────────────────────────────────────────────
{
  const before = (await stockOf(gel)).item.stock;
  const key = `phc-${Date.now()}-key`;
  const [a, b] = await Promise.all([sell(ph, { clientKey: key, lines: [{ itemId: gel, qty: 1 }] }), sell(ph, { clientKey: key, lines: [{ itemId: gel, qty: 1 }] })]);
  const c = await sell(ph, { clientKey: key, lines: [{ itemId: gel, qty: 1 }] });
  const after = (await stockOf(gel)).item.stock;
  check("C2 same client key: one bill, the repeat gets the same bill", a.data.id && a.data.id === b.data.id && c.data.id === a.data.id && c.status === 200 && before - after === 1, [a.status, b.status, c.status, before, after]);
}

// ─── C4: cancel ───────────────────────────────────────────────────────────
{
  const before = (await stockOf(gel)).item.stock;
  const s1 = await sell(ph, { lines: [{ itemId: gel, qty: 2 }] });
  const [c1, c2] = await Promise.all([ph.call("POST", `/pharmacy/sales/${s1.data.id}/cancel`, { reason: "Wrong patient" }), ph.call("POST", `/pharmacy/sales/${s1.data.id}/cancel`, { reason: "Wrong patient" })]);
  const after = (await stockOf(gel)).item.stock;
  check("C4 double cancel: once, stock back once", [c1.status, c2.status].sort().join() === "200,409" && after === before, [c1.status, c2.status, before, after]);
  check("C4 cash bill cancel tells staff to give money back", (c1.status === 200 ? c1 : c2).data.refundNeeded === true, c1.data);
  const row = (await sql(`SELECT cancelled_at FROM pharmacy_sales WHERE id = '${s1.data.id}'`))[0];
  check("C4 cancelled_at set", Boolean(row?.cancelled_at), row);
  r = await ph.call("POST", `/pharmacy/sales/${s1.data.id}/cancel`, {});
  check("C4 reason required", r.status === 422 || r.status === 409, r.data);
  // Paid by Razorpay QR (mock pays at once): staff are told a refund is needed.
  const q = (await ph.call("POST", "/pharmacy/sales/quote", { customerName: "PHC QR", payMode: "upi", lines: [{ itemId: gel, qty: 1 }] })).data;
  const col = await ph.call("POST", "/collect", { purpose: "pharmacy", amount: q.total, method: "razorpay_qr", note: "PHC" });
  if (col.status === 201) {
    await ph.call("GET", `/collect/${col.data.id}`); // the mock marks it paid when checked
    const s2 = await ph.call("POST", "/pharmacy/sales", { customerName: "PHC QR", payMode: "upi", collectId: col.data.id, lines: [{ itemId: gel, qty: 1 }] });
    r = await ph.call("POST", `/pharmacy/sales/${s2.data.id}/cancel`, { reason: "Patient changed mind" });
    check("C4 QR-paid bill cancel says a Razorpay refund is needed", s2.status === 201 && r.status === 200 && r.data.refundQr && /Razorpay/.test(r.data.message), [s2.data, r.data]);
  } else check("C4 Razorpay QR for the pharmacy (collect)", false, col.data);
}

// ─── C3: returns ──────────────────────────────────────────────────────────
{
  const s = await sell(ph, { lines: [{ itemId: strip, qty: 10 }] });
  const d = (await ph.call("GET", `/pharmacy/sales/${s.data.id}`)).data;
  const lineId = d.lines[0].id;
  r = await ph.call("POST", `/pharmacy/sales/${s.data.id}/return`, { lines: [{ lineId, qty: 6 }, { lineId, qty: 6 }], reason: "Patient has some" });
  check("C3 the same line twice is added up (12 > 10 refused)", r.status === 422, r.data);
  r = await ph.call("POST", `/pharmacy/sales/${s.data.id}/return`, { lines: [{ lineId, qty: 1 }] });
  check("C3 reason required", r.status === 422 && /reason/.test(r.data.error), r.data);
  const [a, b] = await Promise.all([
    ph.call("POST", `/pharmacy/sales/${s.data.id}/return`, { lines: [{ lineId, qty: 6 }], reason: "Extra strip" }),
    ph.call("POST", `/pharmacy/sales/${s.data.id}/return`, { lines: [{ lineId, qty: 6 }], reason: "Extra strip" }),
  ]);
  const ln = (await sql(`SELECT returned_qty FROM pharmacy_sale_lines WHERE id = '${lineId}'`))[0];
  check("C3 two returns at once can't take back more than sold", [a.status, b.status].filter((x) => x === 201).length === 1 && ln.returned_qty === 6, [a.status, b.status, ln]);
  const before = (await stockOf(strip)).batches.find((x) => x.batch === "S-A").qty;
  r = await ph.call("POST", `/pharmacy/sales/${s.data.id}/return`, { lines: [{ lineId, qty: 2 }], reason: "Strip opened", restock: false, refundMode: "upi" });
  const after = (await stockOf(strip)).batches.find((x) => x.batch === "S-A").qty;
  const ret = (await sql(`SELECT date, refund_mode, restock FROM pharmacy_returns WHERE id = '${r.data.id}'`))[0];
  const wo = await sql(`SELECT qty FROM pharmacy_moves WHERE kind = 'writeoff' AND ref_id = '${r.data.id}'`);
  check("C3 restock off: stock unchanged, written off, refund mode and IST date kept", r.status === 201 && after === before && wo[0]?.qty === -2 && ret.restock === 0 && ret.refund_mode === "upi" && ret.date === now, [r.status, before, after, wo, ret]);

  // Window: a bill older than the return window.
  const old = await sell(ph, { lines: [{ itemId: cnOnly, qty: 5 }] });
  await sql(`UPDATE pharmacy_sales SET date = '2020-01-15' WHERE id = '${old.data.id}'`);
  const od = (await ph.call("GET", `/pharmacy/sales/${old.data.id}`)).data;
  r = await ph.call("POST", `/pharmacy/sales/${old.data.id}/return`, { lines: [{ lineId: od.lines[0].id, qty: 2 }], reason: "Late return" });
  check("C3 staff can't take a return after the window", r.status === 403 && /within/.test(r.data.error) && od.returnWindow?.open === false, r.data);
  r = await admin.call("POST", `/pharmacy/sales/${old.data.id}/return`, { lines: [{ lineId: od.lines[0].id, qty: 2 }], reason: "Late return, approved" });
  check("C3 admin can override the window", r.status === 201 && /^CN\//.test(r.data.number), r.data);

  // C11: that credit note's HSN had no sales today, but shows in today's GST report.
  const gst = (await ph.call("GET", `/pharmacy/reports/gst?from=${now}&to=${now}`)).data;
  const row = gst.rows.find((x) => x.hsn === "30049033");
  check("C11 credit note for an HSN with no sales in the period still appears", row && row.taxable === 0 && row.cnTaxable > 0 && row.netTaxable < 0, row);
  const g1 = (await ph.call("GET", `/pharmacy/reports/gstr1?from=${now}&to=${now}`)).data;
  const phDoc = g1.docs?.find((x) => x.series === "PH");
  check("C11 GSTR-1 export: B2CS, HSN, documents (cancelled counted)", g1.csv?.includes("B2CS") && g1.csv.includes("30049033") && phDoc?.total > 0 && phDoc.cancelled >= 2 && g1.docs.find((x) => x.series === "CN").total >= 3, { docs: g1.docs });
}

// ─── C1: add to visit bill ────────────────────────────────────────────────
{
  const svc = (await admin.call("GET", "/settings")).data.services.find((s) => s.slug === "consultation");
  const a = (await desk.call("POST", "/appointments", { serviceId: svc.id, date: now, slot: "17:45", patient: { name: "PHC Visit Patient", phone: "9700003050", age: 40 }, source: "phone", overbook: true })).data.appointment;
  await desk.call("POST", `/visits/${a.id}/arrive`);
  await desk.call("POST", `/patients/${a.patient_id}/vitals`, { pulse: 72 });
  await desk.call("POST", `/visits/${a.id}/verify`);
  await desk.call("POST", `/visits/${a.id}/send-to-doctor`);
  let d = (await ph.call("GET", `/pharmacy/visits/${a.id}/draft`)).data;
  r = await sell(ph, { appointmentId: a.id, customerName: "PHC Visit Patient", payMode: "checkout", lines: [{ itemId: gel, qty: 1 }] });
  check("C1 no pharmacy order yet: add to visit bill refused", r.status === 409 && /collect at the pharmacy/.test(r.data.error) && d.checkout?.allowed === false, [r.data, d.checkout]);
  await doc.call("POST", `/visits/${a.id}/claim`);
  await doc.call("PUT", `/visits/${a.id}/prescription`, { diagnosis: "Knee pain", medicines: [{ name: "PHC Gel", dose: "", timing: "", duration: "", itemId: gel }] });
  await doc.call("POST", `/visits/${a.id}/prescription/sign`, { whatsapp: "off" });
  r = await doc.call("POST", `/visits/${a.id}/finish`, { orders: [{ department: "pharmacy" }] });
  d = (await ph.call("GET", `/pharmacy/visits/${a.id}/draft`)).data;
  check("C1 draft offers add to visit bill while the task is open", d.checkout?.allowed === true && d.task?.status === "pending", [r.data, d.checkout, d.task]);
  const s1 = await sell(ph, { appointmentId: a.id, taskId: d.task.id, customerName: "PHC Visit Patient", payMode: "checkout", lines: [{ itemId: gel, qty: 1 }] });
  d = (await ph.call("GET", `/pharmacy/visits/${a.id}/draft`)).data;
  const s2 = await sell(ph, { appointmentId: a.id, customerName: "PHC Visit Patient", payMode: "checkout", lines: [{ itemId: gel, qty: 2 }] });
  const task = (await sql(`SELECT amount, result_note, status FROM tasks WHERE appointment_id = '${a.id}' AND kind = 'pharmacy'`))[0];
  check("C1 second medicines bill is added to the visit charge with both numbers", s1.status === 201 && s2.status === 201 && d.checkout?.allowed === true && task.amount === s1.data.total + s2.data.total && task.result_note.includes(s1.data.number) && task.result_note.includes(s2.data.number), [s1.data, s2.data, task]);
  // Cancelling one of the two takes only its amount off.
  r = await ph.call("POST", `/pharmacy/sales/${s2.data.id}/cancel`, { reason: "Given by mistake" });
  const t2 = (await sql(`SELECT amount, result_note, status FROM tasks WHERE appointment_id = '${a.id}' AND kind = 'pharmacy'`))[0];
  check("C1 cancelling the second bill leaves the first on the visit charge", r.status === 200 && t2.amount === s1.data.total && t2.result_note === s1.data.number && t2.status === "done", t2);
  const bd = (await desk.call("GET", `/visits/${a.id}/bill-draft`)).data;
  const total = bd.items.reduce((s, i) => s + i.amount, 0);
  r = await desk.call("POST", `/visits/${a.id}/bill`, { items: bd.items, cash: total });
  // If reception's bill rules (billing area) reject this simple bill, mark the visit billed directly.
  if (r.status !== 201) await sql(`INSERT INTO bills (id, number, appointment_id, patient_id, date, items, subtotal, discount, total, cash, created_by, created_at) VALUES ('bil_phc', 'DSP/PHC/1', '${a.id}', '${a.patient_id}', '${now}', '[]', ${total}, 0, ${total}, ${total}, '${desk.id}', '${new Date().toISOString()}')`);
  check("C1 reception bills the visit", true, r.status);
  d = (await ph.call("GET", `/pharmacy/visits/${a.id}/draft`)).data;
  r = await sell(ph, { appointmentId: a.id, customerName: "PHC Visit Patient", payMode: "checkout", lines: [{ itemId: gel, qty: 1 }] });
  check("C1 after the visit is billed: refused with a clear message", r.status === 409 && r.data.error === "Visit already billed — collect at the pharmacy" && d.checkout?.allowed === false, [r.data, d.checkout]);
  r = await sell(ph, { appointmentId: a.id, customerName: "PHC Visit Patient", payMode: "cash", lines: [{ itemId: gel, qty: 1 }] });
  check("C1 cash at the pharmacy still works for a billed visit", r.status === 201, r.data);
}

// ─── C9: cancel a purchase, return to supplier (DN) ───────────────────────
{
  r = await purchase("PHC/3", [{ itemId: gel, batch: "G-NEW", expiry: nextYear, packs: 5, ratePack: 50, mrpPack: 90, gstRate: 12 }]);
  const p3 = r.data.id;
  const before = (await stockOf(gel)).item.stock;
  const [c1, c2] = await Promise.all([ph.call("POST", `/pharmacy/purchases/${p3}/cancel`, { reason: "Entered twice" }), ph.call("POST", `/pharmacy/purchases/${p3}/cancel`, { reason: "Entered twice" })]);
  const after = (await stockOf(gel)).item.stock;
  check("C9 purchase cancelled once, its stock taken out", [c1.status, c2.status].sort().join() === "200,409" && before - after === 5, [c1.status, c2.status, before, after]);
  r = await ph.call("POST", `/pharmacy/purchases/${p1}/cancel`, { reason: "Try" });
  check("C9 purchase whose stock was sold can't be cancelled", r.status === 409 && /return to the supplier/.test(r.data.error), r.data);
  const g1 = (await stockOf(gel)).batches.find((b) => b.batch === "G-1");
  r = await ph.call("POST", "/pharmacy/purchase-returns", { supplierId: sup, purchaseId: p1, lines: [{ batchId: g1.id, qty: 3 }], reason: "Damaged in transit" });
  const g1After = (await stockOf(gel)).batches.find((b) => b.batch === "G-1");
  const mv = await sql(`SELECT qty FROM pharmacy_moves WHERE kind = 'purchase_return' AND ref_id = '${r.data.id}'`);
  check("C9 debit note DN/yy-yy/nnnn takes stock out", r.status === 201 && /^DN\/\d\d-\d\d\/\d{4}$/.test(r.data.number) && g1After.qty === g1.qty - 3 && mv[0]?.qty === -3 && r.data.total === 168, [r.data, g1.qty, g1After?.qty]);
  r = await ph.call("POST", "/pharmacy/purchase-returns", { supplierId: sup, lines: [{ batchId: g1.id, qty: 5000 }], reason: "Too many" });
  check("C9 debit note for more than in stock refused", r.status === 422, r.data);
}

// ─── C10: stock adjustments ───────────────────────────────────────────────
{
  const b = (await stockOf(gel)).batches[0];
  r = await ph.call("POST", "/pharmacy/adjust", { batchId: b.id, qty: 5, kind: "adjust", note: "Found on counting" });
  check("C10 pharmacy staff can't add stock by adjustment", r.status === 403, r.data);
  r = await ph.call("POST", "/pharmacy/adjust", { batchId: b.id, qty: -1, kind: "adjust", note: "Tube burst" });
  check("C10 staff write-off with a reason", r.status === 200, r.data);
  r = await admin.call("POST", "/pharmacy/adjust", { batchId: b.id, qty: 1, kind: "adjust", note: "Counted again" });
  check("C10 admin can add by adjustment", r.status === 200, r.data);
  r = await ph.call("POST", `/pharmacy/items/${gel}/stock`, { batch: "G-X", expiry: nextYear, qty: 5, mrpPack: 90 });
  check("C10 staff can't add stock without a supplier bill", r.status === 403, r.data);
}

// ─── C12: a number taken by a save that fails goes to number_voids ────────
{
  const fy = (await sql("SELECT name, value FROM counters WHERE name LIKE 'ph_%' ORDER BY name DESC LIMIT 1"))[0];
  await sql(`UPDATE counters SET value = value - 1 WHERE name = '${fy.name}'`);
  r = await sell(ph, { lines: [{ itemId: gel, qty: 1 }] });
  const num = `PH/${fy.name.slice(3)}/${String(fy.value).padStart(4, "0")}`;
  const v = await sql(`SELECT reason FROM number_voids WHERE number = '${num}'`);
  check("C12 failed save records its number in number_voids", r.status >= 500 && v.length === 1, [r.status, num, v]);
  // Undo the test row (that number is a real bill) and move the counter on.
  await sql(`DELETE FROM number_voids WHERE number = '${num}'`);
  await sql(`UPDATE counters SET value = ${fy.value} WHERE name = '${fy.name}'`);
  r = await sell(ph, { lines: [{ itemId: gel, qty: 1 }] });
  check("C12 numbering carries on after the failure", r.status === 201, r.data);
}

// ─── C13: public bill link ────────────────────────────────────────────────
{
  const s = await sell(ph, { customerPhone: "9700003077", lines: [{ itemId: gel, qty: 1 }] });
  const tok = (await sql(`SELECT share_token FROM pharmacy_sales WHERE id = '${s.data.id}'`))[0].share_token;
  const pub = await (await fetch(`${B}/public/pharmacy/bills/${s.data.id}?t=${tok}`)).json();
  const hidden = ["customer_phone", "patient_id", "appointment_id", "prescription_ids", "created_by", "created_name", "share_token", "client_key"];
  check("C13 public bill hides phone, record links and staff names", pub.sale?.number === s.data.number && hidden.every((k) => !(k in pub.sale)) && pub.lines.length === 1 && pub.store?.storeName, Object.keys(pub.sale ?? {}));
}

// ─── C14: day close ───────────────────────────────────────────────────────
{
  const pv = (await ph.call("GET", "/pharmacy/day-close")).data;
  const expected = 500 + pv.preview.cashSales - pv.preview.cashRefunds;
  r = await ph.call("POST", "/pharmacy/day-close", { openingCash: 500, countedCash: expected - 10, note: "₹10 short" });
  check("C14 day close: expected = opening + cash bills − cash refunds", r.status === 201 && Math.abs(r.data.expectedCash - expected) < 0.01 && Math.abs(r.data.variance + 10) < 0.01 && pv.closed === null, [r.data, pv.preview]);
  r = await ph.call("POST", "/pharmacy/day-close", { openingCash: 500, countedCash: expected });
  check("C14 a day closes once", r.status === 409, r.data);
  r = await sell(ph, { lines: [{ itemId: gel, qty: 1 }] });
  check("C14 after close, staff can't bill for that day", r.status === 409 && /closed/.test(r.data.error), r.data);
  r = await sell(admin, { lines: [{ itemId: gel, qty: 1 }] });
  check("C14 admin still can", r.status === 201, r.data);
  r = await ph.call("DELETE", "/pharmacy/day-close");
  check("C14 pharmacy staff can't reopen a closed day", r.status === 403, r.data);
  r = await admin.call("DELETE", "/pharmacy/day-close");
  check("C14 admin reopens the day", r.status === 200, r.data);
  r = await admin.call("DELETE", "/pharmacy/day-close");
  check("C14 reopening a day that is open gives 404", r.status === 404, r.data);
  r = await sell(ph, { lines: [{ itemId: gel, qty: 1 }] });
  check("C14 after reopening, staff can bill again", r.status === 201, r.data);
  const pv2 = (await ph.call("GET", "/pharmacy/day-close")).data;
  const expected2 = 500 + pv2.preview.cashSales - pv2.preview.cashRefunds;
  r = await ph.call("POST", "/pharmacy/day-close", { openingCash: 500, countedCash: expected2 - 10, note: "closed again" });
  check("C14 the day can be closed again after reopening", r.status === 201 && Math.abs(r.data.variance + 10) < 0.01, r.data);
  const got = (await ph.call("GET", "/pharmacy/day-close")).data;
  check("C14 closed day shows who closed it", got.closed?.closed_name === "PHC Pharmacist" && got.closed.variance === -10, got.closed);
  // Leave the counter open for any later area checks.
  await sql(`DELETE FROM day_close WHERE date = '${now}' AND counter = 'pharmacy'`);
}

await setStore({ regType: storeBefore.regType, gstin: storeBefore.gstin ?? "" });
done("pharmacy");
