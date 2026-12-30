#!/usr/bin/env node
/**
 * Pharmacy stock by Excel: import in strips (+ loose), old qty in units, dry run
 * (preview), expired / this-month rows skipped with warnings, same batch added,
 * "replace all stock" (zero first, then the file; later parts don't zero again),
 * barcode-first matching, file values updating the medicine, the stock download
 * (export) and "Clear stock": preview counts, zero (items, codes and history stay),
 * delete (unused medicines go; a medicine used in a sale is only hidden), admin
 * only, confirm word required.
 *
 * Runs on the shared smoke database: zero / delete touch every medicine, which is
 * fine because the areas after this one don't use pharmacy stock.
 */
import { adminSession, check, done, makeUser, sql } from "./smoke-lib.mjs";

const admin = await adminSession();
const ph = await makeUser(admin, { name: "SIO Pharmacist", username: "sio.pharm", phone: "9700009401", role: "staff", staffType: "pharmacy" });

const ist = new Date(Date.now() + 5.5 * 3600_000).toISOString();
const [y, m] = [Number(ist.slice(0, 4)), Number(ist.slice(5, 7))];
const monthPlus = (n) => {
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};
const later = monthPlus(14);
const ean = (body12) => {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body12[11 - i]) * (i % 2 === 0 ? 3 : 1);
  return body12 + ((10 - (sum % 10)) % 10);
};
const EAN_P = ean("890777000001");
const EAN_U = ean("890777000002");
const one = async (q) => (await sql(q))[0];
const itemId = async (name) => (await one(`SELECT id FROM pharmacy_items WHERE name = '${name}'`))?.id;
const batchOf = async (name, batch) => one(`SELECT b.* FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE i.name = '${name}' AND b.batch = '${batch}'`);
let r;

// ─── Admin only ───────────────────────────────────────────────────────────
r = await ph.call("GET", "/pharmacy/stock/clear/preview");
check("clear preview: pharmacy staff 403", r.status === 403, r.status);
r = await ph.call("POST", "/pharmacy/stock/clear", { mode: "zero", confirm: "ZERO" });
check("clear: pharmacy staff 403", r.status === 403, r.status);
r = await ph.call("POST", "/pharmacy/import", { mode: "replace", rows: [{ name: "SIO Never" }] });
check("import replace: pharmacy staff 403", r.status === 403 && !(await itemId("SIO Never")), r.data);

// ─── Import in strips: dry run (preview) first ───────────────────────────
const file = [
  { line: 2, name: "SIO Pregabid", strength: "75 mg", form: "capsule", packSize: 10, mrp: 150, batch: "PG1", expiry: later, strips: 10, loose: 4, costPack: 90, reorderStrips: 2, barcode: EAN_P },
  { line: 3, name: "SIO Syrup", form: "syrup", packSize: 1, mrp: 118.5, batch: "SY1", expiry: later, strips: 6 },
  { line: 4, name: "SIO Expired", packSize: 10, mrp: 50, batch: "EX1", expiry: monthPlus(-2), strips: 5 },
  { line: 5, name: "SIO ThisMonth", packSize: 10, mrp: 50, batch: "TM1", expiry: monthPlus(0), strips: 2 },
  { line: 6, name: "SIO NoPack", mrp: 30, batch: "NP1", expiry: later, strips: 3 },
];
r = await admin.call("POST", "/pharmacy/import", { rows: file, dryRun: true });
const w = r.data.warnings ?? [];
check("dry run: counts (5 new, 3 batches, 104 + 6 + 30 units, ₹2361 at MRP)", r.status === 200 && r.data.dryRun && r.data.created === 5 && r.data.stocked === 3 && r.data.units === 140 && r.data.value === 1560 + 711 + 90, r.data);
check("dry run: strips + loose → units per row (10 × 10 + 4 = 104)", r.data.rows?.[0]?.units === 104 && r.data.rows?.[0]?.pack === 10 && r.data.rows?.[0]?.status === "new", r.data.rows);
check("dry run: expired and this-month rows warned with row numbers", w.some((x) => /^Row 4:.*expired/.test(x)) && w.some((x) => /^Row 5:.*expires this month/.test(x)), w);
check("dry run: missing pack → 10 with a warning", w.some((x) => /^Row 6:.*no Pack/.test(x)) && r.data.rows?.[4]?.units === 30, w);
check("dry run: nothing written", !(await itemId("SIO Pregabid")), "item exists");

r = await admin.call("POST", "/pharmacy/import", { rows: file });
check("import: saved (5 new, 3 batches, 2 skipped)", r.status === 200 && r.data.created === 5 && r.data.stocked === 3 && r.data.skipped === 2 && r.data.linked === 1 && r.data.qrReady === 5, r.data);
let pg = await batchOf("SIO Pregabid", "PG1");
check("import: strips + loose stored as units (104), cost per unit 9", pg?.qty === 104 && pg?.cost_unit === 9 && Math.abs(pg?.mrp_unit - 15) < 1e-9, pg);
check("import: reorder in strips → units (2 strips = 20)", (await one("SELECT reorder_level FROM pharmacy_items WHERE name = 'SIO Pregabid'"))?.reorder_level === 20);
check("import: expired / this-month rows: medicine saved, no stock", (await itemId("SIO Expired")) && !(await batchOf("SIO Expired", "EX1")) && !(await batchOf("SIO ThisMonth", "TM1")));
check("import: syrup 6 bottles", (await batchOf("SIO Syrup", "SY1"))?.qty === 6);

// ─── Older callers: qty in units; qtyUnit 'strip' ────────────────────────
r = await admin.call("POST", "/pharmacy/import", { rows: [{ name: "SIO Old Units", packSize: 10, mrp: 20, batch: "OL1", expiry: later, qty: 25 }] });
check("import: qty without qtyUnit is units (25)", r.status === 200 && (await batchOf("SIO Old Units", "OL1"))?.qty === 25, r.data);
r = await admin.call("POST", "/pharmacy/import", { qtyUnit: "strip", rows: [{ name: "SIO Old Strips", packSize: 15, mrp: 45, batch: "OS1", expiry: later, qty: 3 }] });
check("import: qtyUnit strip → 3 × 15 = 45 units", r.status === 200 && (await batchOf("SIO Old Strips", "OS1"))?.qty === 45, r.data);
r = await ph.call("POST", "/pharmacy/import", { rows: [{ name: "SIO Staff List", packSize: 10, mrp: 20, batch: "SL1", expiry: later, strips: 2 }] });
check("import by staff: medicine saved, stock not (warning)", r.status === 200 && r.data.created === 1 && r.data.stocked === 0 && r.data.skipped === 1 && /only the admin/.test(r.data.warnings?.[0] ?? "") && !(await batchOf("SIO Staff List", "SL1")), r.data);

// ─── Same batch: add adds ────────────────────────────────────────────────
r = await admin.call("POST", "/pharmacy/import", { rows: [{ name: "sio pregabid", strength: "75 MG", mrp: 150, batch: "pg1", expiry: later, strips: 2 }] });
const pgBatches = await sql("SELECT COUNT(*) AS n FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE i.name = 'SIO Pregabid'");
check("add: same medicine + batch (any case) → qty added (104 + 20), no new batch", r.status === 200 && r.data.created === 0 && (await batchOf("SIO Pregabid", "PG1"))?.qty === 124 && pgBatches[0].n === 1, r.data);

r = await admin.call("POST", "/pharmacy/import", { rows: [{ name: "SIO PREGABID", mrp: 150, batch: "PG1", expiry: later, strips: 0, loose: 0 }] });
check("match: a row without strength finds the only medicine of that name", r.status === 200 && r.data.created === 0 && r.data.updated === 1, r.data);

// ─── Barcode first; file values update the medicine ──────────────────────
r = await admin.call("POST", "/pharmacy/import", { rows: [{ line: 9, name: "Pregabid 75 Capsule", barcode: EAN_P, mrp: 155, manufacturer: "Intas" }, { name: "SIO Syrup", gstRate: 5, hsn: "30049011", boxStrips: 6 }] });
let it = await one("SELECT * FROM pharmacy_items WHERE name = 'SIO Pregabid'");
check("barcode match: other name in file → the barcode's medicine, with a warning", r.status === 200 && r.data.created === 0 && r.data.updated === 2 && it.mrp === 155 && it.manufacturer === "Intas" && r.data.warnings.some((x) => /^Row 9:.*matched SIO Pregabid 75 mg by its barcode/.test(x)), r.data);
it = await one("SELECT * FROM pharmacy_items WHERE name = 'SIO Syrup'");
check("file values update the medicine (GST, HSN, box), others kept", it.gst_rate === 5 && it.hsn === "30049011" && it.box_strips === 6 && it.pack_size === 1 && it.form === "syrup", it);

// ─── Replace: zero everything first, then the file ───────────────────────
const pgId = (await batchOf("SIO Pregabid", "PG1")).id;
const before = await one("SELECT COUNT(*) AS n, SUM(qty) AS u FROM pharmacy_batches WHERE qty > 0");
r = await admin.call("POST", "/pharmacy/import", { mode: "replace", rows: [{ name: "SIO Pregabid", strength: "75 mg", mrp: 150, batch: "PG1", expiry: later, strips: 5 }] });
const others = await one(`SELECT COALESCE(SUM(qty), 0) AS u FROM pharmacy_batches WHERE id != '${pgId}'`);
check("replace: zeroed what was in stock, reported", r.status === 200 && r.data.zeroed?.batches === before.n && r.data.zeroed?.units === before.u, { got: r.data.zeroed, before });
check("replace: same batch is set to the file's qty (5 strips = 50)", (await batchOf("SIO Pregabid", "PG1"))?.qty === 50, await batchOf("SIO Pregabid", "PG1"));
check("replace: every other batch is 0, medicines kept", others.u === 0 && (await itemId("SIO Syrup")), others);
const sy = await batchOf("SIO Syrup", "SY1");
check("replace: a 'reset' move for each zeroed batch", (await one(`SELECT qty, kind FROM pharmacy_moves WHERE batch_id = '${sy.id}' ORDER BY id DESC LIMIT 1`))?.kind === "reset");
r = await admin.call("POST", "/pharmacy/import", { mode: "replace", continues: true, rows: [{ name: "SIO Syrup", mrp: 118.5, batch: "SY1", expiry: later, strips: 2 }] });
check("replace, later part (continues): no second zeroing", r.status === 200 && r.data.zeroed === null && (await batchOf("SIO Syrup", "SY1"))?.qty === 2 && (await batchOf("SIO Pregabid", "PG1"))?.qty === 50, r.data);

// ─── Download (export): every active medicine, every batch in stock ──────
await admin.call("POST", "/pharmacy/import", { rows: [{ name: "SIO Unused", packSize: 10, mrp: 40, batch: "UN1", expiry: later, strips: 3, barcode: EAN_U }, { name: "SIO Sold", packSize: 10, mrp: 60, batch: "SD1", expiry: later, strips: 4 }] });
r = await admin.call("GET", "/pharmacy/stock/export");
const ex = r.data.rows ?? [];
const inStock = await one("SELECT COUNT(*) AS n FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE i.active = 1 AND b.qty > 0");
const activeNoStock = await one("SELECT COUNT(*) AS n FROM pharmacy_items i WHERE active = 1 AND NOT EXISTS (SELECT 1 FROM pharmacy_batches b WHERE b.item_id = i.id AND b.qty > 0)");
check("export: one row per batch in stock + one per medicine without stock", r.status === 200 && ex.filter((x) => x.batchId).length === inStock.n && ex.filter((x) => !x.batchId).length === activeNoStock.n, { rows: ex.length, inStock, activeNoStock });
const exPg = ex.find((x) => x.name === "SIO Pregabid");
check("export: strips / loose / MRP per strip / reorder strips / barcode", exPg?.strips === 5 && exPg?.loose === 0 && exPg?.mrp === 150 && exPg?.reorderStrips === 2 && exPg?.pack === 10 && exPg?.expiry === later && exPg?.barcode === `0${EAN_P}`, exPg);
check("export: medicine without stock has an empty batch", ex.find((x) => x.name === "SIO Expired")?.batch === "", ex.find((x) => x.name === "SIO Expired"));
r = await ph.call("GET", "/pharmacy/stock/export");
check("export: pharmacy staff can download", r.status === 200 && r.data.rows?.length === ex.length, r.status);

// ─── Clear: preview, confirm word, zero ──────────────────────────────────
r = await admin.call("GET", "/pharmacy/stock/clear/preview");
const pv = r.data;
const cnt = await one("SELECT COUNT(*) AS n FROM pharmacy_items");
const st = await one("SELECT COUNT(*) AS n, SUM(qty) AS u, SUM(qty * mrp_unit) AS v FROM pharmacy_batches WHERE qty > 0");
check("preview: medicines, batches, units, value at MRP", r.status === 200 && pv.medicines === cnt.n && pv.stock.batches === st.n && pv.stock.units === st.u && Math.abs(pv.stock.value - st.v) < 0.01 && pv.used + pv.deletable === pv.medicines, { pv, cnt, st });
r = await admin.call("POST", "/pharmacy/stock/clear", { mode: "zero" });
check("zero: no confirm word → 422", r.status === 422, r.data);
r = await admin.call("POST", "/pharmacy/stock/clear", { mode: "zero", confirm: "DELETE" });
check("zero: wrong word → 422", r.status === 422 && /ZERO/.test(r.data.error ?? ""), r.data);
const codesBefore = await one("SELECT COUNT(*) AS n FROM pharmacy_barcodes");
const resetBefore = await one("SELECT COUNT(*) AS n FROM pharmacy_moves WHERE kind = 'reset'");
r = await admin.call("POST", "/pharmacy/stock/clear", { mode: "zero", confirm: "zero" });
check("zero: done, counts of what was cleared", r.status === 200 && r.data.cleared?.batches === st.n && r.data.cleared?.units === st.u, r.data);
check("zero: all stock 0", (await one("SELECT COALESCE(SUM(qty), 0) AS u FROM pharmacy_batches")).u === 0);
check("zero: medicines and QR / barcodes stay", (await one("SELECT COUNT(*) AS n FROM pharmacy_items")).n === cnt.n && (await one("SELECT COUNT(*) AS n FROM pharmacy_barcodes")).n === codesBefore.n);
check("zero: one reset move per batch, with the admin's name", (await one("SELECT COUNT(*) AS n FROM pharmacy_moves WHERE kind = 'reset'")).n === resetBefore.n + st.n && (await one("SELECT note FROM pharmacy_moves WHERE kind = 'reset' ORDER BY id DESC LIMIT 1")).note.startsWith("Stock cleared by"));
check("zero: audited", (await one("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'stock_zero'"))?.n === 1);

// ─── Clear: delete (a medicine used in a sale is only hidden) ────────────
await admin.call("POST", "/pharmacy/import", { rows: [{ name: "SIO Sold", mrp: 60, batch: "SD1", expiry: later, strips: 4 }, { name: "SIO Unused", mrp: 40, batch: "UN1", expiry: later, strips: 3 }] });
const soldId = await itemId("SIO Sold");
const unusedId = await itemId("SIO Unused");
r = await admin.call("POST", "/pharmacy/sales", { customerName: "SIO Walk-in", payMode: "cash", lines: [{ itemId: soldId, qty: 10 }] });
check("setup: a sale of SIO Sold", r.status === 201, r.data);
r = await admin.call("GET", "/pharmacy/stock/clear/preview");
check("preview: the sold medicine counts as used / in bills", r.data.used >= 1 && r.data.inBills >= 1, r.data);
r = await admin.call("POST", "/pharmacy/stock/clear", { mode: "delete", confirm: "ZERO" });
check("delete: ZERO is the wrong word → 422, nothing deleted", r.status === 422 && (await itemId("SIO Unused")), r.data);
const pvDel = (await admin.call("GET", "/pharmacy/stock/clear/preview")).data;
r = await admin.call("POST", "/pharmacy/stock/clear", { mode: "delete", confirm: "delete" });
check("delete: done, counts", r.status === 200 && r.data.deleted?.medicines === pvDel.deletable && r.data.hidden === pvDel.used, { r: r.data, pvDel });
check(
  "delete: unused medicine, its batches, codes and moves are gone",
  !(await itemId("SIO Unused")) &&
    (await one(`SELECT COUNT(*) AS n FROM pharmacy_batches WHERE item_id = '${unusedId}'`)).n === 0 &&
    (await one(`SELECT COUNT(*) AS n FROM pharmacy_barcodes WHERE item_id = '${unusedId}'`)).n === 0 &&
    (await one(`SELECT COUNT(*) AS n FROM pharmacy_moves WHERE item_id = '${unusedId}'`)).n === 0,
);
const sold = await one(`SELECT * FROM pharmacy_items WHERE id = '${soldId}'`);
check("delete: sold medicine kept but hidden, stock 0, bill line and codes kept", sold?.active === 0 && (await one(`SELECT SUM(qty) AS u FROM pharmacy_batches WHERE item_id = '${soldId}'`)).u === 0 && (await one(`SELECT COUNT(*) AS n FROM pharmacy_sale_lines WHERE item_id = '${soldId}'`)).n === 1 && (await one(`SELECT COUNT(*) AS n FROM pharmacy_barcodes WHERE item_id = '${soldId}' AND source = 'own'`)).n >= 2, sold);
r = await admin.call("GET", "/pharmacy/stock/clear/preview");
check("delete: afterwards nothing deletable, no stock", r.data.deletable === 0 && r.data.stock.units === 0 && r.data.active === 0, r.data);
r = await admin.call("GET", "/pharmacy/stock/export");
check("export after delete: hidden medicines are not in the file", r.status === 200 && r.data.rows.length === 0, r.data.rows?.length);
r = await admin.call("POST", "/pharmacy/import", { rows: [{ name: "SIO Sold", mrp: 60, batch: "SD2", expiry: later, strips: 1 }] });
check("import after delete: the hidden medicine comes back (not a new one)", r.status === 200 && r.data.created === 0 && r.data.updated === 1 && (await one(`SELECT active FROM pharmacy_items WHERE id = '${soldId}'`)).active === 1, r.data);

done("stock import / clear");
