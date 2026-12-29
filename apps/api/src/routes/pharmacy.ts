/**
 * In-house pharmacy: medicine list, suppliers, purchase entry (batch + expiry),
 * GST bills from the doctor's prescription, returns (credit notes), stock
 * adjustments, purchase orders and reports (stock, order list, expiry, sales,
 * GST, Schedule H1).
 */
import { isDate, istNow } from "@dsp/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { newId, randomToken, timingSafeEqual } from "../lib/crypto";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { getAppointment } from "../services/booking";
import { allocate, currentMonth, lineTax, nextNumber, notExpired, r2, suggestedQty, type BatchRow } from "../services/pharmacy";
import { maybeSendPrescriptions } from "../services/rxsend";
import { advance } from "./workflow";
import { useCollect } from "./collect";

export const pharmacyRoutes = new Hono<AppEnv>();
const manage = requirePermission("pharmacy.manage");

const FORMS = ["tablet", "capsule", "syrup", "suspension", "injection", "cream", "ointment", "gel", "drops", "powder", "inhaler", "other"] as const;
const SCHEDULES = ["", "H", "H1", "X", "G"] as const;
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expiry as YYYY-MM");

type ItemRow = {
  id: string;
  name: string;
  generic: string;
  strength: string;
  form: string;
  pack_size: number;
  unit: string;
  manufacturer: string;
  hsn: string;
  gst_rate: number;
  mrp: number | null;
  schedule: string;
  reorder_level: number;
  rack: string;
  active: number;
};

const STOCK_SQL = `(SELECT COALESCE(SUM(qty), 0) FROM pharmacy_batches b WHERE b.item_id = i.id AND b.expiry >= ?)`;

// ─── Settings printed on the bill ─────────────────────────────────────────

const storeSchema = z.object({
  storeName: z.string().trim().min(2).max(80),
  address: z.string().trim().max(300),
  phone: z.string().trim().max(20),
  gstin: z.string().trim().toUpperCase().regex(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "GSTIN is 15 characters, e.g. 05ABCDE1234F1Z5"),
  dlNos: z.string().trim().max(120),
  stateCode: z.string().trim().max(2),
  stateName: z.string().trim().max(40),
  pharmacist: z.string().trim().max(80),
  terms: z.string().trim().max(400),
  lowStockDays: z.number().int().min(7).max(90).default(30),
  nearExpiryDays: z.number().int().min(15).max(365).default(90),
});
export type StoreSettings = z.infer<typeof storeSchema>;

async function store(db: D1Database): Promise<StoreSettings> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'pharmacy'").first<{ value: string }>();
  return JSON.parse(r?.value ?? "{}");
}

pharmacyRoutes.get("/settings", manage, async (c) => c.json({ store: await store(c.env.DB) }));
pharmacyRoutes.put("/settings", manage, async (c) => {
  const body = await readJson(c, storeSchema);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('pharmacy', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(JSON.stringify(body), nowIso()),
    auditStmt(c.env.DB, c.get("user").id, "update", "setting", "pharmacy"),
  ]);
  return c.json({ ok: true });
});

// ─── Medicine list ────────────────────────────────────────────────────────

const itemSchema = z.object({
  name: z.string().trim().min(2).max(120),
  generic: z.string().trim().max(160).default(""),
  strength: z.string().trim().max(40).default(""),
  form: z.enum(FORMS).default("tablet"),
  packSize: z.number().int().min(1).max(1000).default(10),
  unit: z.string().trim().max(12).default("tab"),
  manufacturer: z.string().trim().max(80).default(""),
  hsn: z.string().trim().regex(/^\d{4,8}$/, "HSN is 4–8 digits").default("3004"),
  gstRate: z.number().refine((n) => [0, 5, 12, 18, 28].includes(n), "GST rate must be 0, 5, 12, 18 or 28").default(12),
  mrp: z.number().min(0).max(1_000_000).nullable().default(null),
  schedule: z.enum(SCHEDULES).default(""),
  reorderLevel: z.number().int().min(0).max(100_000).default(0),
  rack: z.string().trim().max(20).default(""),
  active: z.boolean().default(true),
});

const itemValues = (b: z.infer<typeof itemSchema>) => [b.name, b.generic, b.strength, b.form, b.packSize, b.unit, b.manufacturer, b.hsn, b.gstRate, b.mrp, b.schedule, b.reorderLevel, b.rack, b.active ? 1 : 0];

function itemView(i: ItemRow & { stock?: number; next_expiry?: string | null }) {
  return {
    id: i.id,
    name: i.name,
    generic: i.generic,
    strength: i.strength,
    form: i.form,
    packSize: i.pack_size,
    unit: i.unit,
    manufacturer: i.manufacturer,
    hsn: i.hsn,
    gstRate: i.gst_rate,
    mrp: i.mrp,
    schedule: i.schedule,
    reorderLevel: i.reorder_level,
    rack: i.rack,
    active: i.active === 1,
    stock: i.stock ?? 0,
    nextExpiry: i.next_expiry ?? null,
  };
}

pharmacyRoutes.get("/items", manage, async (c) => {
  // D1 LIKE patterns are limited to 50 bytes.
  const q = (c.req.query("q") ?? "").trim().slice(0, 30);
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const { results } = await c.env.DB.prepare(
    `SELECT i.*, ${STOCK_SQL} AS stock,
            (SELECT MIN(expiry) FROM pharmacy_batches b WHERE b.item_id = i.id AND b.qty > 0 AND b.expiry >= ?) AS next_expiry
     FROM pharmacy_items i WHERE (? = '' OR i.name LIKE ? OR i.generic LIKE ?) ORDER BY i.active DESC, i.name LIMIT 500`,
  )
    .bind(currentMonth(), currentMonth(), q, like, like)
    .all<ItemRow & { stock: number; next_expiry: string | null }>();
  return c.json({ items: results.map(itemView) });
});

/** Doctor's autocomplete and the pharmacist's bill: name or salt, with stock. */
pharmacyRoutes.get("/items/search", async (c) => {
  if (!can(c, "records.clinical") && !can(c, "pharmacy.manage")) throw new ApiError(403, "Not allowed");
  const q = (c.req.query("q") ?? "").trim().slice(0, 30);
  if (q.length < 2) return c.json({ items: [] });
  const starts = `${q.replace(/[%_]/g, "")}%`;
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const { results } = await c.env.DB.prepare(
    `SELECT i.*, ${STOCK_SQL} AS stock FROM pharmacy_items i
     WHERE i.active = 1 AND (i.name LIKE ? OR i.generic LIKE ?)
     ORDER BY CASE WHEN i.name LIKE ? THEN 0 WHEN i.generic LIKE ? THEN 1 ELSE 2 END, stock = 0, i.name LIMIT 12`,
  )
    .bind(currentMonth(), like, like, starts, starts)
    .all<ItemRow & { stock: number }>();
  return c.json({ items: results.map(itemView) });
});

pharmacyRoutes.post("/items", manage, async (c) => {
  const b = await readJson(c, itemSchema);
  const db = c.env.DB;
  const dup = await db.prepare("SELECT id FROM pharmacy_items WHERE lower(name) = lower(?) AND lower(strength) = lower(?)").bind(b.name, b.strength).first();
  if (dup) throw new ApiError(409, "This medicine is already in the list");
  const id = newId("itm");
  const ts = nowIso();
  await db
    .prepare(
      `INSERT INTO pharmacy_items (name, generic, strength, form, pack_size, unit, manufacturer, hsn, gst_rate, mrp, schedule, reorder_level, rack, active, id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(...itemValues(b), id, ts, ts)
    .run();
  return c.json({ id }, 201);
});

pharmacyRoutes.put("/items/:id", manage, async (c) => {
  const b = await readJson(c, itemSchema);
  const r = await c.env.DB.prepare(
    `UPDATE pharmacy_items SET name = ?, generic = ?, strength = ?, form = ?, pack_size = ?, unit = ?, manufacturer = ?, hsn = ?, gst_rate = ?, mrp = ?, schedule = ?, reorder_level = ?, rack = ?, active = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(...itemValues(b), nowIso(), c.req.param("id"))
    .run();
  if (!r.meta.changes) throw new ApiError(404, "Medicine not found");
  return c.json({ ok: true });
});

pharmacyRoutes.get("/items/:id", manage, async (c) => {
  const db = c.env.DB;
  const item = await db.prepare(`SELECT i.*, ${STOCK_SQL} AS stock FROM pharmacy_items i WHERE i.id = ?`).bind(currentMonth(), c.req.param("id")).first<ItemRow & { stock: number }>();
  if (!item) throw new ApiError(404, "Medicine not found");
  const [{ results: batches }, { results: moves }] = await Promise.all([
    db.prepare("SELECT * FROM pharmacy_batches WHERE item_id = ? AND qty > 0 ORDER BY expiry").bind(item.id).all<BatchRow>(),
    db.prepare("SELECT m.*, u.name AS user_name FROM pharmacy_moves m LEFT JOIN users u ON u.id = m.user_id WHERE m.item_id = ? ORDER BY m.at DESC LIMIT 60").bind(item.id).all(),
  ]);
  return c.json({ item: itemView(item), batches, moves });
});

/** Add stock to one medicine without a supplier bill (opening stock, stock found on counting). */
pharmacyRoutes.post("/items/:id/stock", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      batch: z.string().trim().min(1).max(30),
      expiry: month,
      qty: z.number().int().min(1).max(1_000_000), // units
      mrpPack: z.number().min(0.01).max(1_000_000),
      costPack: z.number().min(0).max(1_000_000).default(0),
      note: z.string().trim().max(200).optional(),
    }),
  );
  const db = c.env.DB;
  const me = c.get("user");
  const item = await db.prepare("SELECT * FROM pharmacy_items WHERE id = ?").bind(c.req.param("id")).first<ItemRow>();
  if (!item) throw new ApiError(404, "Medicine not found");
  const ts = nowIso();
  const mrpUnit = r2(body.mrpPack / item.pack_size);
  const existing = await db
    .prepare("SELECT id FROM pharmacy_batches WHERE item_id = ? AND batch = ? AND expiry = ? AND abs(mrp_unit - ?) < 0.005")
    .bind(item.id, body.batch, body.expiry, mrpUnit)
    .first<{ id: string }>();
  const bid = existing?.id ?? newId("bat");
  await db.batch([
    existing
      ? db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(body.qty, bid)
      : db
          .prepare("INSERT INTO pharmacy_batches (id, item_id, batch, expiry, mrp_unit, cost_unit, gst_rate, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(bid, item.id, body.batch, body.expiry, mrpUnit, r2(body.costPack / item.pack_size), item.gst_rate, body.qty, ts),
    db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, note, user_id) VALUES (?, ?, ?, ?, 'opening', ?, ?)").bind(ts, item.id, bid, body.qty, body.note || "Opening stock", me.id),
    db.prepare("UPDATE pharmacy_items SET mrp = ?, updated_at = ? WHERE id = ?").bind(body.mrpPack, ts, item.id),
    auditStmt(db, me.id, "stock_add", "pharmacy", bid, { item: item.name, qty: body.qty }),
  ]);
  return c.json({ ok: true, batchId: bid }, 201);
});

/**
 * Bulk import from a spreadsheet (CSV parsed in the browser). Creates missing
 * medicines and, when batch/expiry/qty are given, opening stock.
 */
pharmacyRoutes.post("/import", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      rows: z
        .array(
          itemSchema.extend({
            batch: z.string().trim().max(30).optional(),
            expiry: month.optional(),
            qty: z.number().int().min(0).max(1_000_000).optional(), // units
            costPack: z.number().min(0).max(1_000_000).optional(),
          }),
        )
        .min(1)
        // D1 allows ~1,000 queries per request on the free plan; the browser sends 200 rows at a time.
        .max(200),
    }),
  );
  const db = c.env.DB;
  const me = c.get("user");
  let created = 0;
  let stocked = 0;
  const ts = nowIso();
  for (const r of body.rows) {
    let item = await db.prepare("SELECT * FROM pharmacy_items WHERE lower(name) = lower(?) AND lower(strength) = lower(?)").bind(r.name, r.strength).first<ItemRow>();
    if (item && (r.mrp != null || r.unit !== item.unit)) {
      // Importing the same list again fills in MRP and the counting unit.
      await db.prepare("UPDATE pharmacy_items SET mrp = COALESCE(?, mrp), unit = ?, updated_at = ? WHERE id = ?").bind(r.mrp, r.unit || item.unit, ts, item.id).run();
    }
    if (!item) {
      const id = newId("itm");
      await db
        .prepare(
          `INSERT INTO pharmacy_items (name, generic, strength, form, pack_size, unit, manufacturer, hsn, gst_rate, mrp, schedule, reorder_level, rack, active, id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(...itemValues(r), id, ts, ts)
        .run();
      item = (await db.prepare("SELECT * FROM pharmacy_items WHERE id = ?").bind(id).first<ItemRow>())!;
      created++;
    }
    if (r.batch && r.expiry && r.qty && r.mrp) {
      const bid = newId("bat");
      await db.batch([
        db
          .prepare("INSERT INTO pharmacy_batches (id, item_id, batch, expiry, mrp_unit, cost_unit, gst_rate, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(bid, item.id, r.batch, r.expiry, r2(r.mrp / item.pack_size), r2((r.costPack ?? 0) / item.pack_size), item.gst_rate, r.qty, ts),
        db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, note, user_id) VALUES (?, ?, ?, ?, 'opening', 'Imported', ?)").bind(ts, item.id, bid, r.qty, me.id),
      ]);
      stocked++;
    }
  }
  await auditStmt(db, me.id, "import", "pharmacy", null, { rows: body.rows.length, created, stocked }).run();
  return c.json({ created, stocked });
});

// ─── Suppliers ────────────────────────────────────────────────────────────

const supplierSchema = z.object({
  name: z.string().trim().min(2).max(100),
  gstin: z.string().trim().toUpperCase().max(15).default(""),
  dlNo: z.string().trim().max(80).default(""),
  phone: z.string().trim().max(20).default(""),
  address: z.string().trim().max(300).default(""),
  leadDays: z.number().int().min(0).max(60).default(3),
  active: z.boolean().default(true),
});

pharmacyRoutes.get("/suppliers", manage, async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM pharmacy_suppliers ORDER BY active DESC, name").all();
  return c.json({ suppliers: results });
});
pharmacyRoutes.post("/suppliers", manage, async (c) => {
  const b = await readJson(c, supplierSchema);
  const id = newId("sup");
  const ts = nowIso();
  await c.env.DB.prepare("INSERT INTO pharmacy_suppliers (id, name, gstin, dl_no, phone, address, lead_days, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, b.name, b.gstin, b.dlNo, b.phone, b.address, b.leadDays, b.active ? 1 : 0, ts, ts)
    .run();
  return c.json({ id }, 201);
});
pharmacyRoutes.put("/suppliers/:id", manage, async (c) => {
  const b = await readJson(c, supplierSchema);
  await c.env.DB.prepare("UPDATE pharmacy_suppliers SET name = ?, gstin = ?, dl_no = ?, phone = ?, address = ?, lead_days = ?, active = ?, updated_at = ? WHERE id = ?")
    .bind(b.name, b.gstin, b.dlNo, b.phone, b.address, b.leadDays, b.active ? 1 : 0, nowIso(), c.req.param("id"))
    .run();
  return c.json({ ok: true });
});

// ─── Purchases (stock in) ─────────────────────────────────────────────────

pharmacyRoutes.post("/purchases", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      supplierId: z.string(),
      invoiceNo: z.string().trim().min(1).max(40),
      invoiceDate: z.string().refine(isDate),
      orderId: z.string().optional(),
      note: z.string().max(300).optional(),
      lines: z
        .array(
          z.object({
            itemId: z.string(),
            batch: z.string().trim().min(1).max(30),
            expiry: month,
            packs: z.number().min(0.01).max(100_000),
            freePacks: z.number().min(0).max(100_000).default(0),
            ratePack: z.number().min(0).max(1_000_000), // before GST
            mrpPack: z.number().min(0.01).max(1_000_000),
            discountPct: z.number().min(0).max(100).default(0),
            gstRate: z.number().refine((n) => [0, 5, 12, 18, 28].includes(n)),
          }),
        )
        .min(1)
        .max(200),
    }),
  );
  const db = c.env.DB;
  const me = c.get("user");
  const sup = await db.prepare("SELECT id FROM pharmacy_suppliers WHERE id = ?").bind(body.supplierId).first();
  if (!sup) throw new ApiError(422, "Choose a supplier");
  if (await db.prepare("SELECT 1 FROM pharmacy_purchases WHERE supplier_id = ? AND invoice_no = ?").bind(body.supplierId, body.invoiceNo).first()) {
    throw new ApiError(409, "This supplier invoice is already entered");
  }
  const id = newId("pur");
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [];
  let taxable = 0;
  let gst = 0;
  for (const l of body.lines) {
    const item = await db.prepare("SELECT * FROM pharmacy_items WHERE id = ?").bind(l.itemId).first<ItemRow>();
    if (!item) throw new ApiError(422, "A medicine in this bill is not in the list");
    if (!notExpired(l.expiry)) throw new ApiError(422, `${item.name} batch ${l.batch} is already expired`);
    const lineTaxable = r2(l.ratePack * l.packs * (1 - l.discountPct / 100));
    const lineGst = r2((lineTaxable * l.gstRate) / 100);
    taxable += lineTaxable;
    gst += lineGst;
    const units = Math.round((l.packs + l.freePacks) * item.pack_size);
    // Free goods lower the real cost per unit.
    const costUnit = r2(lineTaxable / units);
    const mrpUnit = r2(l.mrpPack / item.pack_size);
    const existing = await db
      .prepare("SELECT id FROM pharmacy_batches WHERE item_id = ? AND batch = ? AND expiry = ? AND abs(mrp_unit - ?) < 0.005")
      .bind(item.id, l.batch, l.expiry, mrpUnit)
      .first<{ id: string }>();
    const bid = existing?.id ?? newId("bat");
    stmts.push(
      existing
        ? db.prepare("UPDATE pharmacy_batches SET qty = qty + ?, cost_unit = ? WHERE id = ?").bind(units, costUnit, bid)
        : db
            .prepare("INSERT INTO pharmacy_batches (id, item_id, batch, expiry, mrp_unit, cost_unit, gst_rate, qty, purchase_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(bid, item.id, l.batch, l.expiry, mrpUnit, costUnit, l.gstRate, units, id, ts),
      db
        .prepare("INSERT INTO pharmacy_purchase_lines (id, purchase_id, item_id, batch_id, packs, free_packs, rate_pack, mrp_pack, discount_pct, gst_rate, taxable, gst) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(newId("pl"), id, item.id, bid, l.packs, l.freePacks, l.ratePack, l.mrpPack, l.discountPct, l.gstRate, lineTaxable, lineGst),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'purchase', ?, ?, ?)").bind(ts, item.id, bid, units, id, body.invoiceNo, me.id),
      db.prepare("UPDATE pharmacy_items SET mrp = ?, gst_rate = ?, updated_at = ? WHERE id = ?").bind(l.mrpPack, l.gstRate, ts, item.id),
    );
  }
  stmts.unshift(
    db
      .prepare("INSERT INTO pharmacy_purchases (id, supplier_id, invoice_no, invoice_date, order_id, taxable, gst, total, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, body.supplierId, body.invoiceNo, body.invoiceDate, body.orderId ?? null, r2(taxable), r2(gst), r2(taxable + gst), body.note ?? null, me.id, ts),
  );
  if (body.orderId) stmts.push(db.prepare("UPDATE pharmacy_orders SET status = 'received', updated_at = ? WHERE id = ?").bind(ts, body.orderId));
  stmts.push(auditStmt(db, me.id, "purchase", "pharmacy", id, { invoice: body.invoiceNo, lines: body.lines.length }));
  await db.batch(stmts);
  return c.json({ id, total: r2(taxable + gst) }, 201);
});

pharmacyRoutes.get("/purchases", manage, async (c) => {
  const { from, to } = range(c);
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, s.name AS supplier_name, (SELECT COUNT(*) FROM pharmacy_purchase_lines l WHERE l.purchase_id = p.id) AS lines
     FROM pharmacy_purchases p JOIN pharmacy_suppliers s ON s.id = p.supplier_id WHERE p.invoice_date BETWEEN ? AND ? ORDER BY p.invoice_date DESC, p.created_at DESC`,
  )
    .bind(from, to)
    .all();
  return c.json({ purchases: results });
});

// ─── Stock adjustment (damaged, expired, counting difference) ─────────────

pharmacyRoutes.post("/adjust", manage, async (c) => {
  const body = await readJson(c, z.object({ batchId: z.string(), qty: z.number().int().min(-100_000).max(100_000).refine((n) => n !== 0), kind: z.enum(["adjust", "expired"]), note: z.string().trim().min(3, "Write the reason").max(200) }));
  const db = c.env.DB;
  const b = await db.prepare("SELECT * FROM pharmacy_batches WHERE id = ?").bind(body.batchId).first<BatchRow>();
  if (!b) throw new ApiError(404, "Batch not found");
  if (b.qty + body.qty < 0) throw new ApiError(422, `Only ${b.qty} in this batch`);
  const ts = nowIso();
  await db.batch([
    db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(body.qty, b.id),
    db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, note, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(ts, b.item_id, b.id, body.qty, body.kind, body.note, c.get("user").id),
    auditStmt(db, c.get("user").id, "stock_adjust", "pharmacy", b.id, body),
  ]);
  return c.json({ ok: true });
});

// ─── Bills ────────────────────────────────────────────────────────────────

/** What the doctors prescribed at this visit, matched to the stock list with a suggested quantity. */
pharmacyRoutes.get("/visits/:id/draft", manage, async (c) => {
  const db = c.env.DB;
  const a = await getAppointment(db, c.req.param("id"));
  const { results: rxs } = await db
    .prepare("SELECT r.id, r.number, r.data, u.name AS doctor_name FROM prescriptions r JOIN users u ON u.id = r.doctor_id WHERE r.appointment_id = ? AND r.status = 'final' ORDER BY r.signed_at")
    .bind(a.id)
    .all<{ id: string; number: string; data: string; doctor_name: string }>();
  const lines = [];
  for (const rx of rxs) {
    const data = JSON.parse(rx.data) as { medicines: { name: string; dose: string; timing: string; duration: string; itemId?: string }[] };
    for (const m of data.medicines) {
      let item = m.itemId ? await db.prepare(`SELECT i.*, ${STOCK_SQL} AS stock FROM pharmacy_items i WHERE i.id = ?`).bind(currentMonth(), m.itemId).first<ItemRow & { stock: number }>() : null;
      if (!item) {
        // Match "Tab. Pregabalin 75 mg" to the list by brand or salt.
        const words = m.name.replace(/^(tab|cap|syp|syr|inj|oint|gel|drops?|susp)\.?\s+/i, "").trim().slice(0, 30);
        item = await db
          .prepare(`SELECT i.*, ${STOCK_SQL} AS stock FROM pharmacy_items i WHERE i.active = 1 AND (lower(i.name) = lower(?) OR lower(i.name) = lower(?) OR lower(i.generic) = lower(?) OR i.name LIKE ? OR i.generic LIKE ?) ORDER BY stock DESC LIMIT 1`)
          .bind(currentMonth(), m.name, words, words, `${words}%`, `${words}%`)
          .first<ItemRow & { stock: number }>();
      }
      lines.push({
        prescriptionId: rx.id,
        doctorName: rx.doctor_name,
        medicine: m,
        item: item ? itemView(item) : null,
        qty: item ? suggestedQty(item.form, m.dose, m.duration) : null,
      });
    }
  }
  const task = await db.prepare("SELECT id, status FROM tasks WHERE appointment_id = ? AND kind = 'pharmacy' ORDER BY created_at DESC LIMIT 1").bind(a.id).first<{ id: string; status: string }>();
  const existing = await db.prepare("SELECT id, number, total FROM pharmacy_sales WHERE appointment_id = ? AND status = 'paid'").bind(a.id).all();
  return c.json({
    patient: { id: a.patient_id, name: a.patient_name, phone: a.patient_phone, uid: a.patient_uid },
    doctorName: rxs.map((r) => r.doctor_name).join(", ") || a.doctor_name,
    prescriptions: rxs.map((r) => ({ id: r.id, number: r.number, doctorName: r.doctor_name })),
    lines,
    task,
    existing: existing.results,
  });
});

const saleSchema = z.object({
  appointmentId: z.string().optional(),
  taskId: z.string().optional(),
  customerName: z.string().trim().min(2).max(80),
  customerPhone: z.string().trim().max(16).optional(),
  doctorName: z.string().trim().max(160).optional(),
  prescriptionIds: z.array(z.string()).max(10).default([]),
  payMode: z.enum(["checkout", "cash", "upi", "card"]),
  payRef: z.string().trim().max(60).optional(),
  collectId: z.string().max(60).optional(),
  lines: z
    .array(z.object({ itemId: z.string(), qty: z.number().int().min(1).max(10_000), discountPct: z.number().min(0).max(100).default(0), batchId: z.string().optional() }))
    .min(1)
    .max(60),
});

/** Exact bill total before saving (for showing the amount on a payment QR). Writes nothing. */
pharmacyRoutes.post("/sales/quote", manage, async (c) => {
  const body = await readJson(c, saleSchema);
  const { total } = await priceSale(c.env.DB, body);
  return c.json({ total });
});

async function priceSale(db: D1Database, body: z.infer<typeof saleSchema>) {
  type Out = { item: ItemRow; batch: BatchRow; qty: number; discountPct: number; tax: ReturnType<typeof lineTax> };
  const out: Out[] = [];
  for (const l of body.lines) {
    const item = await db.prepare("SELECT * FROM pharmacy_items WHERE id = ?").bind(l.itemId).first<ItemRow>();
    if (!item) throw new ApiError(422, "Medicine not found");
    if (item.schedule === "X") throw new ApiError(422, `${item.name} is Schedule X and can't be billed here`);
    const { results: batches } = await db.prepare("SELECT * FROM pharmacy_batches WHERE item_id = ?").bind(item.id).all<BatchRow>();
    const { picks, short } = allocate(batches, l.qty, l.batchId);
    if (short > 0) throw new ApiError(409, `Only ${l.qty - short} ${item.unit} of ${item.name} in stock (not expired)`);
    for (const p of picks) out.push({ item, batch: p.batch, qty: p.qty, discountPct: l.discountPct, tax: lineTax(p.batch.mrp_unit, p.qty, l.discountPct, p.batch.gst_rate) });
  }
  const gross = r2(out.reduce((s, o) => s + o.tax.amount, 0));
  return { out, gross, total: Math.round(gross) };
}

pharmacyRoutes.post("/sales", manage, async (c) => {
  const body = await readJson(c, saleSchema);
  const db = c.env.DB;
  const me = c.get("user");
  let patientId: string | null = null;
  if (body.appointmentId) {
    const a = await getAppointment(db, body.appointmentId);
    patientId = a.patient_id;
  } else if (body.payMode === "checkout") {
    throw new ApiError(422, "A counter sale must be paid at the pharmacy");
  }
  const { out, gross, total } = await priceSale(db, body);
  if (out.some((o) => o.item.schedule === "H1") && !body.prescriptionIds.length && !body.doctorName) {
    throw new ApiError(422, "Schedule H1 medicines need the doctor's name or prescription");
  }
  const sum = (k: "amount" | "taxable" | "cgst" | "sgst") => r2(out.reduce((s, o) => s + o.tax[k], 0));
  const qr = body.collectId ? await useCollect(db, body.collectId, "pharmacy", null, total) : null;
  if (qr && body.payMode !== "upi") throw new ApiError(422, "A QR payment is a UPI payment");
  const mrpValue = r2(out.reduce((s, o) => s + o.batch.mrp_unit * o.qty, 0));
  const id = newId("sal");
  const number = await nextNumber(db, "PH");
  const ts = nowIso();
  const today = istNow().date;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO pharmacy_sales (id, number, date, appointment_id, patient_id, customer_name, customer_phone, doctor_name, prescription_ids, taxable, cgst, sgst, discount, round_off, total, pay_mode, pay_ref, share_token, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, number, today, body.appointmentId ?? null, patientId, body.customerName, body.customerPhone ?? null, body.doctorName ?? null, JSON.stringify(body.prescriptionIds), sum("taxable"), sum("cgst"), sum("sgst"), r2(mrpValue - gross), r2(total - gross), total, body.payMode, qr?.ref ?? body.payRef ?? null, randomToken(18), me.id, ts),
    ...(qr ? [qr.stmt] : []),
  ];
  for (const o of out) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO pharmacy_sale_lines (id, sale_id, item_id, batch_id, name, hsn, batch, expiry, schedule, qty, mrp_unit, discount_pct, gst_rate, taxable, cgst, sgst, amount)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(newId("sl"), id, o.item.id, o.batch.id, [o.item.name, o.item.strength].filter(Boolean).join(" "), o.item.hsn, o.batch.batch, o.batch.expiry, o.item.schedule, o.qty, o.batch.mrp_unit, o.discountPct, o.batch.gst_rate, o.tax.taxable, o.tax.cgst, o.tax.sgst, o.tax.amount),
      // CHECK (qty >= 0) makes the whole bill fail if someone else sold the last strip meanwhile.
      db.prepare("UPDATE pharmacy_batches SET qty = qty - ? WHERE id = ?").bind(o.qty, o.batch.id),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'sale', ?, ?, ?)").bind(ts, o.item.id, o.batch.id, -o.qty, id, number, me.id),
    );
  }
  // The visit's pharmacy task: the amount goes to the checkout bill, or is marked as paid here.
  if (body.taskId) {
    stmts.push(
      db
        .prepare("UPDATE tasks SET status = 'done', amount = ?, result_note = ?, done_at = ?, done_by = ?, assigned_to = COALESCE(assigned_to, ?), updated_at = ? WHERE id = ? AND kind = 'pharmacy' AND status IN ('pending','in_progress')")
        .bind(body.payMode === "checkout" ? total : null, body.payMode === "checkout" ? number : `${number} · ₹${total} paid at pharmacy (${body.payMode})`, ts, me.id, me.id, ts, body.taskId),
    );
  }
  stmts.push(auditStmt(db, me.id, "sale", "pharmacy", id, { number, total, payMode: body.payMode }));
  try {
    await db.batch(stmts);
  } catch (err) {
    if (/CHECK constraint/i.test(String(err))) throw new ApiError(409, "Stock changed while billing. Please try again.");
    throw err;
  }
  if (body.appointmentId) {
    await advance(db, body.appointmentId);
    await maybeSendPrescriptions(c.env, c.executionCtx, body.appointmentId);
  }
  return c.json({ id, number, total }, 201);
});

async function loadSale(db: D1Database, id: string) {
  const sale = await db.prepare("SELECT * FROM pharmacy_sales WHERE id = ?").bind(id).first<any>();
  if (!sale) throw new ApiError(404, "Bill not found");
  const { results: lines } = await db.prepare("SELECT * FROM pharmacy_sale_lines WHERE sale_id = ? ORDER BY rowid").bind(id).all<any>();
  const { results: returns } = await db.prepare("SELECT * FROM pharmacy_returns WHERE sale_id = ? ORDER BY created_at").bind(id).all<any>();
  const seller = await db.prepare("SELECT name FROM users WHERE id = ?").bind(sale.created_by).first<{ name: string }>();
  return { sale: { ...sale, created_name: seller?.name ?? null, prescription_ids: JSON.parse(sale.prescription_ids) }, lines, returns: returns.map((r) => ({ ...r, lines: JSON.parse(r.lines) })), store: await store(db) };
}

pharmacyRoutes.get("/sales", manage, async (c) => {
  const { from, to } = range(c);
  const { results } = await c.env.DB.prepare("SELECT s.*, u.name AS created_name FROM pharmacy_sales s LEFT JOIN users u ON u.id = s.created_by WHERE s.date BETWEEN ? AND ? ORDER BY s.created_at DESC LIMIT 500")
    .bind(from, to)
    .all();
  return c.json({ sales: results });
});
pharmacyRoutes.get("/sales/:id", manage, async (c) => c.json(await loadSale(c.env.DB, c.req.param("id"))));

pharmacyRoutes.get("/sales/:id/share", manage, async (c) => {
  const { sale } = await loadSale(c.env.DB, c.req.param("id"));
  const url = `${c.env.PUBLIC_SITE_URL}/bill?id=${sale.id}&t=${sale.share_token}`;
  const text = `नमस्ते ${String(sale.customer_name).split(" ")[0]}, दक्ष मेडिकल स्टोर (DSP Neuro Center) का बिल ${sale.number}: ₹${sale.total}\n${url}`;
  const phone = String(sale.customer_phone ?? "").replace(/\D/g, "");
  const to = phone.length === 10 ? `91${phone}` : phone;
  return c.json({ url, text, waUrl: `https://wa.me/${to}?text=${encodeURIComponent(text)}` });
});

pharmacyRoutes.post("/sales/:id/cancel", manage, async (c) => {
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3).max(200) }));
  const db = c.env.DB;
  const me = c.get("user");
  const { sale, lines } = await loadSale(db, c.req.param("id"));
  if (sale.status !== "paid") throw new ApiError(409, "Already cancelled");
  if (sale.date !== istNow().date && me.role !== "admin") throw new ApiError(403, "Only the admin can cancel an older bill. Use a return instead.");
  if (sale.returned > 0) throw new ApiError(409, "This bill has returns. Return the rest instead of cancelling.");
  if (sale.appointment_id && sale.pay_mode === "checkout" && (await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(sale.appointment_id).first())) {
    throw new ApiError(409, "The visit bill already includes these medicines. Cancel that bill first, or make a return.");
  }
  const ts = nowIso();
  const stmts = [
    db.prepare("UPDATE pharmacy_sales SET status = 'cancelled', cancelled_reason = ? WHERE id = ?").bind(body.reason, sale.id),
    ...lines.flatMap((l) => [
      db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(l.qty, l.batch_id),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'cancel', ?, ?, ?)").bind(ts, l.item_id, l.batch_id, l.qty, sale.id, sale.number, me.id),
    ]),
    // The visit goes back to the pharmacy so medicines can be billed again.
    ...(sale.appointment_id
      ? [db.prepare("UPDATE tasks SET status = 'pending', amount = NULL, result_note = NULL, done_at = NULL, updated_at = ? WHERE appointment_id = ? AND kind = 'pharmacy' AND (result_note LIKE ? OR result_note = ?)").bind(ts, sale.appointment_id, `${sale.number}%`, sale.number)]
      : []),
    auditStmt(db, me.id, "sale_cancel", "pharmacy", sale.id, body),
  ];
  await db.batch(stmts);
  return c.json({ ok: true });
});

/** Return some medicines: a credit note, stock back, and the visit charge reduced if not billed yet. */
pharmacyRoutes.post("/sales/:id/return", manage, async (c) => {
  const body = await readJson(c, z.object({ lines: z.array(z.object({ lineId: z.string(), qty: z.number().int().min(1) })).min(1), reason: z.string().trim().max(200).optional() }));
  const db = c.env.DB;
  const me = c.get("user");
  const { sale, lines } = await loadSale(db, c.req.param("id"));
  if (sale.status !== "paid") throw new ApiError(409, "This bill is cancelled");
  const out: { line: any; qty: number; tax: ReturnType<typeof lineTax> }[] = [];
  for (const r of body.lines) {
    const line = lines.find((l) => l.id === r.lineId);
    if (!line) throw new ApiError(422, "Line not on this bill");
    if (r.qty > line.qty - line.returned_qty) throw new ApiError(422, `Only ${line.qty - line.returned_qty} of ${line.name} can be returned`);
    out.push({ line, qty: r.qty, tax: lineTax(line.mrp_unit, r.qty, line.discount_pct, line.gst_rate) });
  }
  const total = r2(out.reduce((s, o) => s + o.tax.amount, 0));
  const id = newId("ret");
  const number = await nextNumber(db, "CN");
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("INSERT INTO pharmacy_returns (id, number, sale_id, lines, total, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, number, sale.id, JSON.stringify(out.map((o) => ({ lineId: o.line.id, name: o.line.name, batch: o.line.batch, hsn: o.line.hsn, gstRate: o.line.gst_rate, qty: o.qty, ...o.tax }))), total, body.reason ?? null, me.id, ts),
    db.prepare("UPDATE pharmacy_sales SET returned = returned + ? WHERE id = ?").bind(total, sale.id),
    ...out.flatMap((o) => [
      db.prepare("UPDATE pharmacy_sale_lines SET returned_qty = returned_qty + ? WHERE id = ?").bind(o.qty, o.line.id),
      db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(o.qty, o.line.batch_id),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'return', ?, ?, ?)").bind(ts, o.line.item_id, o.line.batch_id, o.qty, id, number, me.id),
    ]),
    auditStmt(db, me.id, "sale_return", "pharmacy", id, { sale: sale.number, total }),
  ];
  let refund: "cash" | "bill" = "cash";
  if (sale.appointment_id && sale.pay_mode === "checkout" && !(await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(sale.appointment_id).first())) {
    // Not paid yet: lower what the patient pays at checkout instead of handing back cash.
    refund = "bill";
    stmts.push(db.prepare("UPDATE tasks SET amount = MAX(0, amount - ?), updated_at = ? WHERE appointment_id = ? AND kind = 'pharmacy' AND result_note = ?").bind(Math.round(total), ts, sale.appointment_id, sale.number));
  }
  await db.batch(stmts);
  return c.json({ id, number, total, refund }, 201);
});

// ─── Purchase orders ──────────────────────────────────────────────────────

const orderLines = z.array(z.object({ itemId: z.string(), name: z.string().max(160), packs: z.number().min(1).max(100_000), note: z.string().max(100).optional() })).min(1).max(200);

pharmacyRoutes.get("/orders", manage, async (c) => {
  const { results } = await c.env.DB.prepare("SELECT o.*, s.name AS supplier_name, s.phone AS supplier_phone FROM pharmacy_orders o JOIN pharmacy_suppliers s ON s.id = o.supplier_id ORDER BY o.created_at DESC LIMIT 100").all<any>();
  return c.json({ orders: results.map((o) => ({ ...o, lines: JSON.parse(o.lines) })) });
});
pharmacyRoutes.post("/orders", manage, async (c) => {
  const body = await readJson(c, z.object({ supplierId: z.string(), lines: orderLines, note: z.string().max(300).optional() }));
  const db = c.env.DB;
  const id = newId("po");
  const number = await nextNumber(db, "PO");
  const ts = nowIso();
  await db.prepare("INSERT INTO pharmacy_orders (id, number, supplier_id, lines, status, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?)")
    .bind(id, number, body.supplierId, JSON.stringify(body.lines), body.note ?? null, c.get("user").id, ts, ts)
    .run();
  return c.json({ id, number }, 201);
});
pharmacyRoutes.patch("/orders/:id", manage, async (c) => {
  const body = await readJson(c, z.object({ status: z.enum(["draft", "sent", "received", "cancelled"]).optional(), lines: orderLines.optional() }));
  const db = c.env.DB;
  if (body.lines) await db.prepare("UPDATE pharmacy_orders SET lines = ?, updated_at = ? WHERE id = ? AND status = 'draft'").bind(JSON.stringify(body.lines), nowIso(), c.req.param("id")).run();
  if (body.status) await db.prepare("UPDATE pharmacy_orders SET status = ?, updated_at = ? WHERE id = ?").bind(body.status, nowIso(), c.req.param("id")).run();
  return c.json({ ok: true });
});
pharmacyRoutes.get("/orders/:id/share", manage, async (c) => {
  const db = c.env.DB;
  const o = await db.prepare("SELECT o.*, s.name AS supplier_name, s.phone AS supplier_phone FROM pharmacy_orders o JOIN pharmacy_suppliers s ON s.id = o.supplier_id WHERE o.id = ?").bind(c.req.param("id")).first<any>();
  if (!o) throw new ApiError(404, "Order not found");
  const st = await store(db);
  const lines = JSON.parse(o.lines) as { name: string; packs: number; note?: string }[];
  const text = [`*Purchase order ${o.number}*`, `${st.storeName}${st.gstin ? ` · GSTIN ${st.gstin}` : ""}`, `To: ${o.supplier_name}`, "", ...lines.map((l, i) => `${i + 1}. ${l.name} × ${l.packs}${l.note ? ` (${l.note})` : ""}`), "", o.note ?? "", `Phone: +${st.phone}`].join("\n").trim();
  const phone = String(o.supplier_phone ?? "").replace(/\D/g, "");
  return c.json({ text, waUrl: `https://wa.me/${phone.length === 10 ? `91${phone}` : phone}?text=${encodeURIComponent(text)}` });
});

// ─── Reports ──────────────────────────────────────────────────────────────

function range(c: Context<AppEnv>) {
  const today = istNow().date;
  const from = c.req.query("from") ?? today;
  const to = c.req.query("to") ?? today;
  if (!isDate(from) || !isDate(to)) throw new ApiError(422, "Dates must be YYYY-MM-DD");
  return { from, to };
}

pharmacyRoutes.get("/reports/stock", manage, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.name, i.strength, i.generic, i.unit, i.pack_size, i.reorder_level, i.rack,
            COALESCE(SUM(CASE WHEN b.expiry >= ? THEN b.qty END), 0) AS qty,
            COALESCE(SUM(CASE WHEN b.expiry < ? THEN b.qty END), 0) AS expired_qty,
            ROUND(COALESCE(SUM(CASE WHEN b.expiry >= ? THEN b.qty * b.cost_unit END), 0), 2) AS cost_value,
            ROUND(COALESCE(SUM(CASE WHEN b.expiry >= ? THEN b.qty * b.mrp_unit END), 0), 2) AS mrp_value,
            MIN(CASE WHEN b.qty > 0 AND b.expiry >= ? THEN b.expiry END) AS next_expiry
     FROM pharmacy_items i LEFT JOIN pharmacy_batches b ON b.item_id = i.id WHERE i.active = 1 GROUP BY i.id ORDER BY i.name`,
  )
    .bind(...Array(5).fill(currentMonth()))
    .all<{ cost_value: number; mrp_value: number }>();
  return c.json({ items: results, totals: { cost: r2(results.reduce((s, r) => s + r.cost_value, 0)), mrp: r2(results.reduce((s, r) => s + r.mrp_value, 0)) } });
});

/**
 * Order list: medicines at or below their reorder level, or that won't last
 * the next `lowStockDays` at the last 30 days' pace. Suggested packs cover
 * twice that pace (or twice the reorder level), minus stock on hand.
 */
pharmacyRoutes.get("/reports/reorder", manage, async (c) => {
  const db = c.env.DB;
  const st = await store(db);
  const days = st.lowStockDays ?? 30;
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT i.id, i.name, i.strength, i.pack_size, i.unit, i.reorder_level, i.mrp,
              ${STOCK_SQL} AS stock,
              COALESCE((SELECT -SUM(m.qty) FROM pharmacy_moves m WHERE m.item_id = i.id AND m.kind = 'sale' AND m.at >= ?), 0)
                - COALESCE((SELECT SUM(m.qty) FROM pharmacy_moves m WHERE m.item_id = i.id AND m.kind IN ('return','cancel') AND m.at >= ?), 0) AS sold30,
              (SELECT s.id FROM pharmacy_purchase_lines l JOIN pharmacy_purchases p ON p.id = l.purchase_id JOIN pharmacy_suppliers s ON s.id = p.supplier_id WHERE l.item_id = i.id ORDER BY p.invoice_date DESC LIMIT 1) AS supplier_id,
              (SELECT s.name FROM pharmacy_purchase_lines l JOIN pharmacy_purchases p ON p.id = l.purchase_id JOIN pharmacy_suppliers s ON s.id = p.supplier_id WHERE l.item_id = i.id ORDER BY p.invoice_date DESC LIMIT 1) AS supplier_name,
              (SELECT l.rate_pack FROM pharmacy_purchase_lines l JOIN pharmacy_purchases p ON p.id = l.purchase_id WHERE l.item_id = i.id ORDER BY p.invoice_date DESC LIMIT 1) AS last_rate
       FROM pharmacy_items i WHERE i.active = 1`,
    )
    .bind(currentMonth(), since, since)
    .all<{ id: string; name: string; strength: string; pack_size: number; unit: string; reorder_level: number; stock: number; sold30: number; supplier_id: string | null; supplier_name: string | null; last_rate: number | null; mrp: number | null }>();
  const list = results
    .map((r) => {
      const need = (r.sold30 / 30) * days;
      const low = r.stock <= r.reorder_level || (r.sold30 > 0 && r.stock < need);
      const target = Math.max(r.reorder_level * 2, need * 2);
      const packs = Math.max(1, Math.ceil((target - r.stock) / r.pack_size));
      const daysLeft = r.sold30 > 0 ? Math.floor(r.stock / (r.sold30 / 30)) : null;
      return { ...r, low, packs, daysLeft };
    })
    .filter((r) => r.low && (r.reorder_level > 0 || r.sold30 > 0 || r.stock === 0))
    .sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999));
  return c.json({ items: list, days });
});

pharmacyRoutes.get("/reports/expiry", manage, async (c) => {
  const db = c.env.DB;
  const st = await store(db);
  const days = Number(c.req.query("days") ?? st.nearExpiryDays ?? 90);
  const limit = new Date(Date.now() + days * 86400_000).toISOString().slice(0, 7);
  const { results } = await db
    .prepare(
      `SELECT b.*, i.name, i.strength, i.unit, ROUND(b.qty * b.cost_unit, 2) AS cost_value, ROUND(b.qty * b.mrp_unit, 2) AS mrp_value,
              (SELECT s.name FROM pharmacy_purchases p JOIN pharmacy_suppliers s ON s.id = p.supplier_id WHERE p.id = b.purchase_id) AS supplier_name
       FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE b.qty > 0 AND b.expiry <= ? ORDER BY b.expiry, i.name`,
    )
    .bind(limit)
    .all<any>();
  return c.json({ batches: results.map((b) => ({ ...b, expired: b.expiry < currentMonth() })), days });
});

pharmacyRoutes.get("/reports/sales", manage, async (c) => {
  const db = c.env.DB;
  const { from, to } = range(c);
  const [{ results: days }, { results: modes }, { results: top }, ret] = await Promise.all([
    db.prepare("SELECT date, COUNT(*) AS bills, SUM(total) AS total, ROUND(SUM(taxable), 2) AS taxable, ROUND(SUM(cgst + sgst), 2) AS gst FROM pharmacy_sales WHERE status = 'paid' AND date BETWEEN ? AND ? GROUP BY date ORDER BY date").bind(from, to).all(),
    db.prepare("SELECT pay_mode, COUNT(*) AS bills, SUM(total) AS total FROM pharmacy_sales WHERE status = 'paid' AND date BETWEEN ? AND ? GROUP BY pay_mode").bind(from, to).all(),
    db
      .prepare("SELECT l.name, SUM(l.qty - l.returned_qty) AS qty, ROUND(SUM(l.amount), 2) AS amount FROM pharmacy_sale_lines l JOIN pharmacy_sales s ON s.id = l.sale_id WHERE s.status = 'paid' AND s.date BETWEEN ? AND ? GROUP BY l.item_id ORDER BY amount DESC LIMIT 20")
      .bind(from, to)
      .all(),
    db.prepare("SELECT COALESCE(SUM(r.total), 0) AS total FROM pharmacy_returns r WHERE substr(r.created_at, 1, 10) BETWEEN ? AND ?").bind(from, to).first<{ total: number }>(),
  ]);
  const gross = (days as { total: number }[]).reduce((s, d) => s + d.total, 0);
  return c.json({ from, to, days, modes, top, totals: { gross, returns: r2(ret?.total ?? 0), net: r2(gross - (ret?.total ?? 0)) } });
});

/** GST summary for the CA: HSN-wise and rate-wise, sales less credit notes. */
pharmacyRoutes.get("/reports/gst", manage, async (c) => {
  const db = c.env.DB;
  const { from, to } = range(c);
  const { results: sales } = await db
    .prepare(
      `SELECT l.hsn, l.gst_rate, SUM(l.qty) AS qty, ROUND(SUM(l.taxable), 2) AS taxable, ROUND(SUM(l.cgst), 2) AS cgst, ROUND(SUM(l.sgst), 2) AS sgst, ROUND(SUM(l.amount), 2) AS amount
       FROM pharmacy_sale_lines l JOIN pharmacy_sales s ON s.id = l.sale_id WHERE s.status = 'paid' AND s.date BETWEEN ? AND ? GROUP BY l.hsn, l.gst_rate ORDER BY l.hsn, l.gst_rate`,
    )
    .bind(from, to)
    .all<{ hsn: string; gst_rate: number; taxable: number; cgst: number; sgst: number; amount: number }>();
  const { results: rets } = await db.prepare("SELECT lines FROM pharmacy_returns WHERE substr(created_at, 1, 10) BETWEEN ? AND ?").bind(from, to).all<{ lines: string }>();
  const credit = new Map<string, { taxable: number; cgst: number; sgst: number; amount: number }>();
  for (const r of rets) {
    for (const l of JSON.parse(r.lines) as { hsn: string; gstRate: number; taxable: number; cgst: number; sgst: number; amount: number }[]) {
      const k = `${l.hsn}|${l.gstRate}`;
      const cur = credit.get(k) ?? { taxable: 0, cgst: 0, sgst: 0, amount: 0 };
      credit.set(k, { taxable: r2(cur.taxable + l.taxable), cgst: r2(cur.cgst + l.cgst), sgst: r2(cur.sgst + l.sgst), amount: r2(cur.amount + l.amount) });
    }
  }
  const rows = sales.map((s) => {
    const cn = credit.get(`${s.hsn}|${s.gst_rate}`) ?? { taxable: 0, cgst: 0, sgst: 0, amount: 0 };
    return { ...s, cnTaxable: cn.taxable, netTaxable: r2(s.taxable - cn.taxable), netCgst: r2(s.cgst - cn.cgst), netSgst: r2(s.sgst - cn.sgst) };
  });
  const tot = (k: "netTaxable" | "netCgst" | "netSgst") => r2(rows.reduce((s, r) => s + r[k], 0));
  const { results: purchases } = await db.prepare("SELECT ROUND(SUM(taxable), 2) AS taxable, ROUND(SUM(gst), 2) AS gst FROM pharmacy_purchases WHERE invoice_date BETWEEN ? AND ?").bind(from, to).all();
  return c.json({ from, to, rows, totals: { taxable: tot("netTaxable"), cgst: tot("netCgst"), sgst: tot("netSgst") }, purchases: purchases[0] ?? { taxable: 0, gst: 0 }, store: await store(db) });
});

/** Schedule H1 register (and X/H): required by the Drugs and Cosmetics Rules. */
pharmacyRoutes.get("/reports/h1", manage, async (c) => {
  const { from, to } = range(c);
  const { results } = await c.env.DB.prepare(
    `SELECT s.date, s.number, s.customer_name, s.customer_phone, s.doctor_name, l.name, l.schedule, l.batch, l.expiry, l.qty, l.returned_qty
     FROM pharmacy_sale_lines l JOIN pharmacy_sales s ON s.id = l.sale_id WHERE s.status = 'paid' AND l.schedule IN ('H1','X') AND s.date BETWEEN ? AND ? ORDER BY s.created_at`,
  )
    .bind(from, to)
    .all();
  return c.json({ rows: results });
});

// ─── Patient's copy of the bill (link sent on WhatsApp) ───────────────────

export const pharmacyPublic = new Hono<AppEnv>();
pharmacyPublic.get("/bills/:id", async (c) => {
  const db = c.env.DB;
  const row = await db.prepare("SELECT share_token FROM pharmacy_sales WHERE id = ?").bind(c.req.param("id")).first<{ share_token: string }>();
  const enc = new TextEncoder();
  if (!row || !timingSafeEqual(enc.encode(row.share_token), enc.encode(c.req.query("t") ?? ""))) throw new ApiError(404, "Bill not found");
  const data = await loadSale(db, c.req.param("id"));
  c.header("Cache-Control", "no-store");
  return c.json({ ...data, sale: { ...data.sale, share_token: undefined, created_by: undefined } });
});
