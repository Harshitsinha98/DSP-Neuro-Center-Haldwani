#!/usr/bin/env node
/**
 * Pharmacy barcodes: scan lookup (unknown, linked, EAN-13 and GS1 QR of the same
 * pack, GS1 batch picks the batch, own DK sticker picks its batch), linking rules
 * (conflict 409, admin replace, own codes refused, reception can't link), barcodes
 * from a medicine form, CSV import and purchase lines, a sale pinned to the scanned
 * batch, and physical stock counts (start / save / apply, staff write-off allowed,
 * extra stock admin only, cancel).
 */
import { adminSession, check, done, makeUser, sql, today } from "./smoke-lib.mjs";

const admin = await adminSession();
const ph = await makeUser(admin, { name: "BCS Pharmacist", username: "bcs.pharm", phone: "9700007101", role: "staff", staffType: "pharmacy" });
const desk = await makeUser(admin, { name: "BCS Desk", username: "bcs.desk", phone: "9700007102", role: "staff", staffType: "reception" });

const now = today();
const [y, m] = [Number(now.slice(0, 4)), Number(now.slice(5, 7))];
const monthPlus = (n) => {
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};
const soon = monthPlus(3);
const later = monthPlus(14);
/** EAN-13 with a correct check digit. */
const ean = (body12) => {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body12[11 - i]) * (i % 2 === 0 ? 3 : 1);
  return body12 + ((10 - (sum % 10)) % 10);
};
const EAN_A = ean("890555000001");
const EAN_B = ean("890555000002");
const EAN_C = ean("890555000003");
const EAN_D = ean("890555000004");
const gtinA = `0${EAN_A}`;
const yymm = (ym) => ym.slice(2, 4) + ym.slice(5, 7);
const scan = (s, code) => s.call("GET", `/pharmacy/scan?code=${encodeURIComponent(code)}`);
let r;

const sup = (await ph.call("POST", "/pharmacy/suppliers", { name: "BCS Distributors" })).data.id;
const mk = async (b) => (await ph.call("POST", "/pharmacy/items", { form: "tablet", gstRate: 12, packSize: 10, ...b })).data.id;
const A = await mk({ name: "BCS Alpha", strength: "10 mg" });
const B = await mk({ name: "BCS Beta", strength: "20 mg" });

// ─── Lookup of unknown codes ─────────────────────────────────────────────
r = await scan(ph, EAN_A);
check("scan: unknown EAN-13 → none, parsed as GTIN-14", r.status === 200 && r.data.match === "none" && r.data.parsed.kind === "gtin" && r.data.parsed.code === gtinA, r.data);
r = await scan(ph, `01${gtinA}17${yymm(later)}3110NEWB1`);
check("scan: unknown GS1 → none but batch / expiry parsed for purchase entry", r.data.match === "none" && r.data.parsed.batch === "NEWB1" && r.data.parsed.expiry === later, r.data.parsed);
r = await scan(desk, EAN_A);
check("scan: reception (no pharmacy or clinical permission) → 403", r.status === 403, r.status);
r = await desk.call("POST", "/pharmacy/barcodes", { code: EAN_A, itemId: A });
check("link: reception can't link a barcode", r.status === 403, r.status);

// ─── Link and look up ────────────────────────────────────────────────────
r = await ph.call("POST", "/pharmacy/barcodes", { code: EAN_A, itemId: A });
check("link: pharmacist links the EAN-13 to a medicine", r.status === 201 && r.data.code === gtinA, r.data);
r = await scan(ph, EAN_A);
check("scan: linked EAN → item, one strip per scan", r.data.match === "item" && r.data.item?.id === A && r.data.packUnits === 10 && Array.isArray(r.data.batches), r.data);
r = await scan(ph, `(01)${gtinA}(17)${yymm(later)}31(10)ZZ9`);
check("scan: GS1 QR of the same pack finds the same medicine", r.data.match === "item" && r.data.item?.id === A && r.data.parsed.batch === "ZZ9", r.data);
r = await ph.call("POST", "/pharmacy/barcodes", { code: EAN_A, itemId: A, packUnits: 100 });
check("link: same code again updates units per scan", r.status === 200 && r.data.packUnits === 100, r.data);
await ph.call("POST", "/pharmacy/barcodes", { code: EAN_A, itemId: A, packUnits: 0 });

// ─── Purchase lines carry the scanned code ───────────────────────────────
const purchase = (invoiceNo, lines) => ph.call("POST", "/pharmacy/purchases", { supplierId: sup, invoiceNo, invoiceDate: now, lines });
r = await purchase("BCS/1", [
  { itemId: A, batch: "BX1", expiry: later, packs: 5, ratePack: 40, mrpPack: 80, gstRate: 12, barcode: `01${gtinA}17${yymm(later)}0010BX1` },
  { itemId: A, batch: "BX0", expiry: soon, packs: 2, ratePack: 40, mrpPack: 80, gstRate: 12 },
  { itemId: B, batch: "BY1", expiry: later, packs: 3, ratePack: 40, mrpPack: 80, gstRate: 12, barcode: EAN_B },
]);
check("purchase: saved with scanned lines, new code linked", r.status === 201 && r.data.linked === 1 && r.data.barcodeWarnings?.length === 0, r.data);
r = await scan(ph, EAN_B);
check("purchase: the new code now finds its medicine", r.data.match === "item" && r.data.item?.id === B, r.data);
r = await purchase("BCS/2", [{ itemId: B, batch: "BY1", expiry: later, packs: 1, ratePack: 40, mrpPack: 80, gstRate: 12, barcode: EAN_A }]);
check("purchase: a code linked to another medicine is reported, not moved", r.status === 201 && r.data.linked === 0 && /linked to BCS Alpha/.test(r.data.barcodeWarnings?.[0] ?? ""), r.data);

const detail = (await ph.call("GET", `/pharmacy/items/${A}`)).data;
const bx1 = detail.batches.find((b) => b.batch === "BX1");
const bx0 = detail.batches.find((b) => b.batch === "BX0");
r = await scan(ph, `01${gtinA}17${yymm(later)}0010bx1`);
check("scan: GS1 batch (any case) picks that batch", r.data.match === "batch" && r.data.batch?.id === bx1?.id && r.data.batch.sellable === true && r.data.batches.length === 2, r.data);

// ─── Conflicts ───────────────────────────────────────────────────────────
r = await ph.call("POST", "/pharmacy/barcodes", { code: EAN_A, itemId: B });
check("link: code of another medicine → 409", r.status === 409 && r.data.code === "barcode_taken" && /BCS Alpha/.test(r.data.error), r.data);
r = await ph.call("POST", "/pharmacy/barcodes", { code: EAN_A, itemId: B, replace: true });
check("link: staff can't move a code (replace) → 403", r.status === 403, r.status);
r = await admin.call("POST", "/pharmacy/barcodes", { code: EAN_A, itemId: B, replace: true });
check("link: admin moves the code", r.status === 200 && (await scan(ph, EAN_A)).data.item?.id === B, r.data);
await admin.call("POST", "/pharmacy/barcodes", { code: EAN_A, itemId: A, replace: true });

// ─── Own DK sticker (rows are made by the Labels page; here by SQL) ──────
await sql(`INSERT INTO pharmacy_barcodes (code, item_id, batch_id, pack_units, source, created_at) VALUES ('DK9990001', '${A}', '${bx1.id}', 1, 'own', '${new Date().toISOString()}')`);
r = await scan(ph, "dk9990001");
check("scan: own sticker → its batch, units as printed", r.data.match === "batch" && r.data.batch?.id === bx1.id && r.data.packUnits === 1 && r.data.source === "own", r.data);
r = await ph.call("POST", "/pharmacy/barcodes", { code: "DK9990002", itemId: A });
check("link: own DK codes can't be linked by hand", r.status === 422, r.data);
r = await ph.call("DELETE", "/pharmacy/barcodes/DK9990001");
check("unlink: own sticker code is admin only", r.status === 403, r.status);

// ─── Barcodes from the medicine form and the CSV import ──────────────────
r = await ph.call("POST", "/pharmacy/items", { name: "BCS Delta", strength: "5 mg", barcodes: [EAN_D] });
check("item form: new medicine with a scanned barcode", r.status === 201 && (await scan(ph, EAN_D)).data.item?.id === r.data.id, r.data);
r = await ph.call("POST", "/pharmacy/items", { name: "BCS Gamma", strength: "5 mg", barcodes: [EAN_B] });
check("item form: barcode of another medicine → 409, nothing saved", r.status === 409 && !(await sql("SELECT id FROM pharmacy_items WHERE name = 'BCS Gamma'")).length, r.data);
r = await ph.call("POST", "/pharmacy/import", {
  rows: [
    { name: "BCS Import One", barcode: EAN_C },
    { name: "BCS Import Two", barcode: EAN_A },
  ],
});
check("import: barcode column links new codes, warns on taken ones", r.status === 200 && r.data.linked === 1 && r.data.warnings?.length === 1 && /BCS Alpha/.test(r.data.warnings[0]), r.data);
r = await scan(ph, EAN_C);
check("import: imported code finds the medicine", r.data.item?.name === "BCS Import One", r.data.item);
r = await ph.call("GET", `/pharmacy/items/${A}/barcodes`);
check("item barcodes list (company + own)", r.status === 200 && r.data.barcodes.some((b) => b.code === gtinA && b.source === "mfr") && r.data.barcodes.some((b) => b.code === "DK9990001" && b.batch === "BX1"), r.data);

// ─── A sale pinned to the scanned batch (not the first-expiring one) ─────
r = await ph.call("POST", "/pharmacy/sales", { customerName: "BCS Walk-in", payMode: "cash", lines: [{ itemId: A, qty: 10, batchId: bx1.id }] });
let sale = (await ph.call("GET", `/pharmacy/sales/${r.data.id}`)).data;
check("sale: scanned batch is used, not FEFO", r.status === 201 && sale.lines?.length === 1 && sale.lines[0].batch === "BX1", sale.lines);
r = await ph.call("POST", "/pharmacy/sales", { customerName: "BCS Walk-in", payMode: "cash", lines: [{ itemId: A, qty: 10 }] });
sale = (await ph.call("GET", `/pharmacy/sales/${r.data.id}`)).data;
check("sale: without a scan the first-expiring batch is used", sale.lines?.[0]?.batch === "BX0", sale.lines);

// ─── Stock count ─────────────────────────────────────────────────────────
const qtyOf = async (id) => (await sql(`SELECT qty FROM pharmacy_batches WHERE id = '${id}'`))[0].qty;
const bx1Qty = await qtyOf(bx1.id); // 40
const bx0Qty = await qtyOf(bx0.id); // 10
r = await ph.call("POST", "/pharmacy/stock-counts", { note: "BCS shelf A" });
const cnt = r.data.id;
check("count: started", r.status === 201 && cnt, r.data);
r = await ph.call("POST", "/pharmacy/stock-counts", {});
check("count: starting again continues the open count", r.status === 200 && r.data.id === cnt && r.data.existing, r.data);
r = await ph.call("PUT", `/pharmacy/stock-counts/${cnt}`, { lines: [{ batchId: bx1.id, counted: bx1Qty - 3 }, { batchId: bx0.id, counted: bx0Qty }] });
check("count: progress saved with the system figure", r.status === 200 && r.data.lines.length === 2 && r.data.lines.find((l) => l.batchId === bx1.id)?.system === bx1Qty && r.data.totals.shortUnits === 3 && r.data.totals.excessUnits === 0, r.data);
check("count: shortage valued at cost", r.data.totals.shortValue === 12, r.data.totals);
r = await ph.call("GET", `/pharmacy/stock-counts/${cnt}`);
check("count: read back with names", r.data.lines.find((l) => l.batchId === bx1.id)?.name === "BCS Alpha" && r.data.count.status === "open", r.data);
r = await ph.call("POST", `/pharmacy/stock-counts/${cnt}/apply`, { reason: "x" });
check("count: apply needs a reason", r.status === 422, r.status);
r = await ph.call("POST", `/pharmacy/stock-counts/${cnt}/apply`, { reason: "Shelf count June" });
check("count: staff can apply a shortage (write-off)", r.status === 200 && r.data.adjusted === 1, r.data);
check("count: batch reduced by the shortage only", (await qtyOf(bx1.id)) === bx1Qty - 3 && (await qtyOf(bx0.id)) === bx0Qty);
const mv = await sql(`SELECT qty, kind, note FROM pharmacy_moves WHERE ref_id = '${cnt}'`);
check("count: adjustment move recorded", mv.length === 1 && mv[0].qty === -3 && mv[0].kind === "adjust" && /Stock count/.test(mv[0].note), mv);
r = await ph.call("POST", `/pharmacy/stock-counts/${cnt}/apply`, { reason: "again" });
check("count: applying twice → 409", r.status === 409, r.status);
r = await ph.call("PUT", `/pharmacy/stock-counts/${cnt}`, { lines: [] });
check("count: an applied count can't be changed", r.status === 409, r.status);

const cnt2 = (await ph.call("POST", "/pharmacy/stock-counts", {})).data.id;
r = await ph.call("PUT", `/pharmacy/stock-counts/${cnt2}`, { lines: [{ batchId: bx0.id, counted: bx0Qty + 2 }] });
check("count: extra stock shows as excess", r.data.totals?.excessUnits === 2, r.data);
r = await ph.call("POST", `/pharmacy/stock-counts/${cnt2}/apply`, { reason: "Found two" });
check("count: staff can't add stock found extra → 403", r.status === 403, r.status);
r = await admin.call("POST", `/pharmacy/stock-counts/${cnt2}/apply`, { reason: "Found two" });
check("count: admin applies the excess", r.status === 200 && (await qtyOf(bx0.id)) === bx0Qty + 2, r.data);

const cnt3 = (await ph.call("POST", "/pharmacy/stock-counts", {})).data.id;
r = await ph.call("PUT", `/pharmacy/stock-counts/${cnt3}`, { lines: [{ batchId: "bat_nope", counted: 1 }] });
check("count: unknown batch refused", r.status === 422, r.status);
r = await ph.call("POST", `/pharmacy/stock-counts/${cnt3}/cancel`);
check("count: cancel", r.status === 200 && (await ph.call("GET", `/pharmacy/stock-counts/${cnt3}`)).data.count.status === "cancelled", r.data);
r = await ph.call("GET", "/pharmacy/stock-counts");
check("count: list", r.status === 200 && r.data.counts.filter((x) => [cnt, cnt2, cnt3].includes(x.id)).length === 3, r.data);

// ─── Unlink ──────────────────────────────────────────────────────────────
r = await ph.call("DELETE", `/pharmacy/barcodes/${EAN_B}`);
check("unlink: staff removes a company code", r.status === 200 && (await scan(ph, EAN_B)).data.match === "none", r.data);

done("barcodes");
