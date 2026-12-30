/**
 * In-house pharmacy: medicine list, suppliers, purchase entry (batch + expiry),
 * GST bills from the doctor's prescription, returns (credit notes), stock
 * adjustments, purchase orders, returns to the supplier (debit notes), the
 * counter's day close and reports (stock, order list, expiry, sales, GST,
 * GSTR-1 export, Schedule H1), barcodes (scan lookup, linking a company's
 * barcode to a medicine) and physical stock counts.
 *
 * Document numbers (PH, CN, DN) are taken only after every check has passed;
 * if the save still fails the number goes to number_voids.
 */
import { isDate, isOwnCode, istNow, normalizeCode, parseScan } from "@dsp/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, expiredLink, requirePermission, shareLinkExpired } from "../lib/auth";
import { newId, randomToken, timingSafeEqual } from "../lib/crypto";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { getAppointment } from "../services/booking";
import {
  allocate,
  assertChanged,
  batchWithNumber,
  billingRules,
  currentMonth,
  exactUnitMrp,
  gstinValid,
  isGuardError,
  lineTax,
  nextNumber,
  notExpired,
  r2,
  sellable,
  suggestedQty,
  type BatchRow,
  type TaxMode,
} from "../services/pharmacy";
import { ensureOwnCodes, ownKey } from "../services/owncodes";
import { maybeSendPrescriptions } from "../services/rxsend";
import { advance } from "./workflow";
import { refUsed, useCollect } from "./collect";

export const pharmacyRoutes = new Hono<AppEnv>();
const manage = requirePermission("pharmacy.manage");

const FORMS = ["tablet", "capsule", "syrup", "suspension", "injection", "cream", "ointment", "gel", "drops", "powder", "inhaler", "other"] as const;
const SCHEDULES = ["", "H", "H1", "X", "G"] as const;
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expiry as YYYY-MM");
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;
const isAdmin = (c: Context<AppEnv>) => c.get("user").role === "admin";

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
  /** Strips (packs) in one box. */
  box_strips: number;
  created_at: string;
};

const STOCK_SQL = `(SELECT COALESCE(SUM(qty), 0) FROM pharmacy_batches b WHERE b.item_id = i.id AND b.expiry >= ?)`;

/** Whole days from one YYYY-MM-DD to another. */
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000);
/** IST date of an ISO timestamp column, in SQL. */
const IST_DATE = (col: string) => `substr(datetime(${col}, '+330 minutes'), 1, 10)`;

// ─── Settings printed on the bill ─────────────────────────────────────────

const REG_TYPES = ["regular", "composition", "unregistered"] as const;
const storeSchema = z
  .object({
    storeName: z.string().trim().min(2).max(80),
    address: z.string().trim().max(300),
    phone: z.string().trim().max(20),
    gstin: z.string().trim().toUpperCase().regex(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "GSTIN is 15 characters, e.g. 05ABCDE1234F1Z5"),
    // regular: charges CGST/SGST (Tax Invoice); composition: Bill of Supply, no tax collected; unregistered: cash memo.
    regType: z.enum(REG_TYPES).optional(),
    dlNos: z.string().trim().max(120),
    stateCode: z.string().trim().max(2),
    stateName: z.string().trim().max(40),
    pharmacist: z.string().trim().max(80),
    terms: z.string().trim().max(400),
    lowStockDays: z.number().int().min(7).max(90).default(30),
    nearExpiryDays: z.number().int().min(15).max(365).default(90),
  })
  .superRefine((s, ctx) => {
    const mode = s.regType ?? (s.gstin ? "regular" : "unregistered");
    if (mode !== "unregistered" && !s.gstin) ctx.addIssue({ code: "custom", path: ["gstin"], message: "Enter the store's GSTIN for a registered store" });
    if (s.gstin && mode !== "unregistered") {
      if (!gstinValid(s.gstin)) ctx.addIssue({ code: "custom", path: ["gstin"], message: "This GSTIN is not valid (the last character does not match). Please check the number." });
      else if (s.stateCode && s.gstin.slice(0, 2) !== s.stateCode.padStart(2, "0")) ctx.addIssue({ code: "custom", path: ["gstin"], message: `GSTIN must start with the state code ${s.stateCode}` });
    }
  });
export type StoreSettings = z.infer<typeof storeSchema>;

async function store(db: D1Database): Promise<StoreSettings> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'pharmacy'").first<{ value: string }>();
  return JSON.parse(r?.value ?? "{}");
}

/** How the store bills today. Only a regular registration with a valid GSTIN charges GST. */
export function taxModeOf(st: Pick<StoreSettings, "gstin" | "regType">): TaxMode {
  const mode = st.regType ?? (st.gstin ? "regular" : "unregistered");
  if (mode === "regular" && !(st.gstin && gstinValid(st.gstin))) return "unregistered";
  return mode;
}

pharmacyRoutes.get("/settings", manage, async (c) => {
  const st = await store(c.env.DB);
  const rules = await billingRules(c.env.DB);
  return c.json({
    store: { ...st, regType: st.regType ?? (st.gstin ? "regular" : "unregistered") },
    taxMode: taxModeOf(st),
    rules: { pharmacyDiscountCapPct: rules.pharmacyDiscountCapPct, returnDays: rules.returnDays },
  });
});
pharmacyRoutes.put("/settings", manage, async (c) => {
  const body = await readJson(c, storeSchema);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('pharmacy', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(JSON.stringify(body), nowIso()),
    auditStmt(c.env.DB, c.get("user").id, "update", "setting", "pharmacy", { regType: body.regType, gstin: body.gstin }),
  ]);
  return c.json({ ok: true, taxMode: taxModeOf(body) });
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
  // Strips (packs) per box, for the BOX label: one box scan adds packSize × boxStrips units.
  // Left out = 10 for a new medicine, unchanged when editing.
  boxStrips: z.number().int().min(1).max(1000).optional(),
});

const itemValues = (b: z.infer<typeof itemSchema>) => [b.name, b.generic, b.strength, b.form, b.packSize, b.unit, b.manufacturer, b.hsn, b.gstRate, b.mrp, b.schedule, b.reorderLevel, b.rack, b.active ? 1 : 0];

function itemView(i: ItemRow & { stock?: number; next_expiry?: string | null; has_mfr?: number }) {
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
    boxStrips: i.box_strips ?? 10,
    stock: i.stock ?? 0,
    nextExpiry: i.next_expiry ?? null,
    createdAt: i.created_at,
    ...(i.has_mfr != null ? { hasCompanyCode: i.has_mfr === 1 } : {}),
  };
}

pharmacyRoutes.get("/items", manage, async (c) => {
  // D1 LIKE patterns are limited to 50 bytes.
  const q = (c.req.query("q") ?? "").trim().slice(0, 30);
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const { results } = await c.env.DB.prepare(
    `SELECT i.*, ${STOCK_SQL} AS stock,
            (SELECT MIN(expiry) FROM pharmacy_batches b WHERE b.item_id = i.id AND b.qty > 0 AND b.expiry >= ?) AS next_expiry,
            EXISTS (SELECT 1 FROM pharmacy_barcodes bc WHERE bc.item_id = i.id AND bc.source = 'mfr') AS has_mfr
     FROM pharmacy_items i WHERE (? = '' OR i.name LIKE ? OR i.generic LIKE ?) ORDER BY i.active DESC, i.name LIMIT 500`,
  )
    .bind(currentMonth(), currentMonth(), q, like, like)
    .all<ItemRow & { stock: number; next_expiry: string | null; has_mfr: number }>();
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

// Company barcodes can be given when a medicine is saved (scanned into the form).
const itemWithCodes = itemSchema.extend({ barcodes: z.array(z.string().trim().min(1).max(300)).max(10).default([]) });

pharmacyRoutes.post("/items", manage, async (c) => {
  const { barcodes, ...b } = await readJson(c, itemWithCodes);
  const db = c.env.DB;
  const me = c.get("user");
  const dup = await db.prepare("SELECT id FROM pharmacy_items WHERE lower(name) = lower(?) AND lower(strength) = lower(?)").bind(b.name, b.strength).first();
  if (dup) throw new ApiError(409, "This medicine is already in the list");
  const keys = await checkCodes(db, barcodes, null);
  const id = newId("itm");
  const ts = nowIso();
  await db.batch([
    db
      .prepare(
        `INSERT INTO pharmacy_items (name, generic, strength, form, pack_size, unit, manufacturer, hsn, gst_rate, mrp, schedule, reorder_level, rack, active, box_strips, id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(...itemValues(b), b.boxStrips ?? 10, id, ts, ts),
    ...keys.map((k) => linkStmt(db, k, id, me.id, ts)),
    ...(keys.length ? [auditStmt(db, me.id, "barcode_link", "pharmacy", id, { item: b.name, codes: keys })] : []),
  ]);
  // Its STRIP and BOX QR codes are ready at once, for printing labels.
  const own = (await ensureOwnCodes(db, [{ itemId: id }], me.id)).get(ownKey(id));
  return c.json({ id, codes: own ?? null }, 201);
});

pharmacyRoutes.put("/items/:id", manage, async (c) => {
  const { barcodes, ...b } = await readJson(c, itemWithCodes);
  const db = c.env.DB;
  const me = c.get("user");
  const id = c.req.param("id");
  // Only adds codes; removing one is DELETE /barcodes/:code.
  const keys = await checkCodes(db, barcodes, id);
  const ts = nowIso();
  const [r] = await db.batch([
    db
      .prepare(
        `UPDATE pharmacy_items SET name = ?, generic = ?, strength = ?, form = ?, pack_size = ?, unit = ?, manufacturer = ?, hsn = ?, gst_rate = ?, mrp = ?, schedule = ?, reorder_level = ?, rack = ?, active = ?, box_strips = COALESCE(?, box_strips), updated_at = ? WHERE id = ?`,
      )
      .bind(...itemValues(b), b.boxStrips ?? null, ts, id),
    // Inserts nothing when the medicine doesn't exist (the batch is checked below).
    ...keys.map((k) => db.prepare("INSERT OR IGNORE INTO pharmacy_barcodes (code, item_id, pack_units, source, created_by, created_at) SELECT ?, id, 0, 'mfr', ?, ? FROM pharmacy_items WHERE id = ?").bind(k, me.id, ts, id)),
  ]);
  if (!r?.meta.changes) throw new ApiError(404, "Medicine not found");
  if (keys.length) await auditStmt(db, me.id, "barcode_link", "pharmacy", id, { item: b.name, codes: keys }).run();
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

// ─── Barcodes ─────────────────────────────────────────────────────────────
// A company barcode (EAN-13 on the strip, GTIN in the pack's QR) points at a
// medicine; our own DK… sticker points at one batch (made on the Labels page).
// Codes are stored as normalizeCode(parseScan(raw).code), so the EAN-13 and the
// GS1 QR of the same pack find the same row.

type CodeRow = { code: string; item_id: string; batch_id: string | null; pack_units: number; source: string };

/** The lookup key for what a scanner typed. */
const codeKey = (raw: string) => normalizeCode(parseScan(raw).code);

function batchView(b: BatchRow, withCost: boolean) {
  return {
    id: b.id,
    batch: b.batch,
    expiry: b.expiry,
    qty: b.qty,
    mrpUnit: b.mrp_unit,
    gstRate: b.gst_rate,
    ...(withCost ? { costUnit: b.cost_unit } : {}),
    expired: b.expiry < currentMonth(),
    // Expiring this month: still in date but not sold (see allocate).
    sellable: sellable(b.expiry),
  };
}

const linkStmt = (db: D1Database, key: string, itemId: string, userId: string, ts: string, packUnits = 0) =>
  db.prepare("INSERT OR IGNORE INTO pharmacy_barcodes (code, item_id, pack_units, source, created_by, created_at) VALUES (?, ?, ?, 'mfr', ?, ?)").bind(key, itemId, packUnits, userId, ts);

/** Rows already holding these keys (one query). */
async function codesTaken(db: D1Database, keys: string[]) {
  if (!keys.length) return [];
  const { results } = await db
    .prepare("SELECT bc.code, bc.item_id, i.name, i.strength FROM pharmacy_barcodes bc JOIN pharmacy_items i ON i.id = bc.item_id WHERE bc.code IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(keys))
    .all<{ code: string; item_id: string; name: string; strength: string }>();
  return results;
}

/** Keys for codes given with a medicine; refuses own codes and codes that belong to another medicine. */
async function checkCodes(db: D1Database, raws: string[], itemId: string | null) {
  const keys = [...new Set(raws.map(codeKey))];
  for (const k of keys) {
    if (k.length < 4) throw new ApiError(422, `Barcode "${k}" is too short`);
    if (isOwnCode(k)) throw new ApiError(422, "DK… codes are our own stickers. Print them from Labels.");
  }
  const other = (await codesTaken(db, keys)).find((r) => r.item_id !== itemId);
  if (other) throw new ApiError(409, `Barcode ${other.code} is already linked to ${[other.name, other.strength].filter(Boolean).join(" ")}`, "barcode_taken");
  return keys;
}

/**
 * What a scan is: the parsed code, and the medicine (and batch) it belongs to.
 * The batch is our own sticker's batch, or for a GS1 / labelled QR the batch
 * of that medicine with the same batch number. `batches` are the medicine's
 * batches in stock, for picking one.
 */
pharmacyRoutes.get("/scan", async (c) => {
  if (!can(c, "records.clinical") && !can(c, "pharmacy.manage")) throw new ApiError(403, "Not allowed");
  const raw = (c.req.query("code") ?? "").slice(0, 300);
  if (!raw.trim()) throw new ApiError(422, "Scan or type a code");
  const p = parseScan(raw);
  const parsed = { kind: p.kind, code: p.code, gtin: p.gtin ?? null, batch: p.batch ?? null, expiry: p.expiry ?? null, serial: p.serial ?? null };
  const db = c.env.DB;
  const m = currentMonth();
  const row = await db
    .prepare(
      `SELECT bc.batch_id AS bc_batch, bc.pack_units AS bc_units, bc.source AS bc_source, bc.pack_kind AS bc_kind, i.*, ${STOCK_SQL} AS stock,
              (SELECT MIN(expiry) FROM pharmacy_batches b WHERE b.item_id = i.id AND b.qty > 0 AND b.expiry >= ?) AS next_expiry
       FROM pharmacy_barcodes bc JOIN pharmacy_items i ON i.id = bc.item_id WHERE bc.code = ?`,
    )
    .bind(m, m, p.code)
    .first<ItemRow & { stock: number; next_expiry: string | null; bc_batch: string | null; bc_units: number; bc_source: string; bc_kind: string | null }>();
  if (!row) return c.json({ parsed, match: "none", item: null, batch: null, packUnits: null, source: null, kind: null, batches: [] });
  const { results } = await db
    .prepare("SELECT * FROM pharmacy_batches WHERE item_id = ? AND (qty > 0 OR id = ? OR upper(batch) = upper(?)) ORDER BY expiry, created_at")
    .bind(row.id, row.bc_batch ?? "", p.batch ?? "")
    .all<BatchRow>();
  let batch = row.bc_batch ? results.find((b) => b.id === row.bc_batch) : undefined;
  if (!batch && p.batch) {
    const want = p.batch.toUpperCase();
    const same = results.filter((b) => b.batch.toUpperCase() === want);
    // The same batch number can exist at two MRPs: prefer the one that can be sold.
    batch = same.find((b) => b.qty > 0 && sellable(b.expiry)) ?? same.find((b) => b.qty > 0) ?? same[0];
  }
  const withCost = can(c, "pharmacy.manage");
  // Our own labels say STRIP or BOX (codes from before 0021 have no kind: they are strip labels).
  const kind = row.bc_source === "own" ? (row.bc_kind === "box" ? "box" : "strip") : null;
  const pack = Math.max(1, row.pack_size || 1);
  return c.json({
    parsed,
    match: batch ? "batch" : "item",
    item: itemView(row),
    batch: batch ? batchView(batch, withCost) : null,
    // Units one scan adds: what the code was linked with, else one strip, or one full box for a BOX label.
    packUnits: row.bc_units || (kind === "box" ? pack * Math.max(1, row.box_strips || 1) : pack),
    source: row.bc_source,
    kind,
    batches: results.filter((b) => b.qty > 0).map((b) => batchView(b, withCost)),
  });
});

/** Link a company's barcode to a medicine. */
pharmacyRoutes.post("/barcodes", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      code: z.string().trim().min(1).max(300),
      itemId: z.string(),
      // Units one scan adds; 0 = one pack of the medicine (a strip). A box code can add 10 strips.
      packUnits: z.number().int().min(0).max(100_000).optional(),
      // Move a code linked to another medicine (admin only).
      replace: z.boolean().default(false),
    }),
  );
  const key = codeKey(body.code);
  if (key.length < 4) throw new ApiError(422, "This code is too short to use");
  if (isOwnCode(key)) throw new ApiError(422, "DK… codes are our own stickers. Print them from Labels.");
  const db = c.env.DB;
  const me = c.get("user");
  const item = await db.prepare("SELECT id, name, strength FROM pharmacy_items WHERE id = ?").bind(body.itemId).first<{ id: string; name: string; strength: string }>();
  if (!item) throw new ApiError(404, "Medicine not found");
  const prev = await db.prepare("SELECT bc.*, i.name FROM pharmacy_barcodes bc JOIN pharmacy_items i ON i.id = bc.item_id WHERE bc.code = ?").bind(key).first<CodeRow & { name: string }>();
  const moving = Boolean(prev && prev.item_id !== item.id);
  if (prev && moving) {
    if (!body.replace) throw new ApiError(409, `This barcode is already linked to ${prev.name}`, "barcode_taken");
    if (!isAdmin(c)) throw new ApiError(403, "Only the admin can move a barcode to another medicine");
    if (prev.source === "own") throw new ApiError(422, "DK… codes are our own stickers. Print them from Labels.");
  }
  const ts = nowIso();
  const packUnits = body.packUnits ?? (prev && !moving ? prev.pack_units : 0);
  const stmt = !prev
    ? linkStmt(db, key, item.id, me.id, ts, packUnits)
    : moving
      ? db.prepare("UPDATE pharmacy_barcodes SET item_id = ?, batch_id = NULL, pack_units = ?, created_by = ?, created_at = ? WHERE code = ?").bind(item.id, packUnits, me.id, ts, key)
      : db.prepare("UPDATE pharmacy_barcodes SET pack_units = ? WHERE code = ?").bind(packUnits, key);
  const [r] = await db.batch([stmt, auditStmt(db, me.id, moving ? "barcode_move" : prev ? "barcode_update" : "barcode_link", "pharmacy", key, { item: item.name, from: moving ? prev!.name : undefined, packUnits })]);
  // Someone else linked the same code a moment ago (INSERT OR IGNORE changed nothing).
  if (!prev && !r?.meta.changes) throw new ApiError(409, "This barcode was just linked by someone else. Scan it again.", "barcode_taken");
  return c.json({ code: key, itemId: item.id, packUnits }, prev ? 200 : 201);
});

pharmacyRoutes.get("/items/:id/barcodes", manage, async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  if (!(await db.prepare("SELECT 1 FROM pharmacy_items WHERE id = ?").bind(id).first())) throw new ApiError(404, "Medicine not found");
  // Medicines from before QR labels get their STRIP and BOX codes the first time they are opened.
  const own = (await ensureOwnCodes(db, [{ itemId: id }], c.get("user").id)).get(ownKey(id)) ?? null;
  const { results } = await db
    .prepare(
      `SELECT bc.code, bc.pack_units, bc.source, CASE WHEN bc.source = 'own' THEN COALESCE(bc.pack_kind, 'strip') END AS pack_kind, bc.batch_id, b.batch, b.expiry, bc.created_at, u.name AS created_name
       FROM pharmacy_barcodes bc LEFT JOIN pharmacy_batches b ON b.id = bc.batch_id LEFT JOIN users u ON u.id = bc.created_by
       WHERE bc.item_id = ? ORDER BY bc.source, bc.batch_id IS NOT NULL, bc.created_at, bc.code LIMIT 200`,
    )
    .bind(id)
    .all();
  return c.json({ barcodes: results, own });
});

pharmacyRoutes.delete("/barcodes/:code", manage, async (c) => {
  const db = c.env.DB;
  const key = normalizeCode(c.req.param("code"));
  const row = await db.prepare("SELECT bc.*, i.name FROM pharmacy_barcodes bc JOIN pharmacy_items i ON i.id = bc.item_id WHERE bc.code = ?").bind(key).first<CodeRow & { name: string }>();
  if (!row) throw new ApiError(404, "Barcode not found");
  // A printed sticker stays on the shelf: removing its code makes it unreadable.
  if (row.source === "own" && !isAdmin(c)) throw new ApiError(403, "Only the admin can remove our own sticker codes");
  await db.batch([db.prepare("DELETE FROM pharmacy_barcodes WHERE code = ?").bind(key), auditStmt(db, c.get("user").id, "barcode_unlink", "pharmacy", key, { item: row.name, source: row.source })]);
  return c.json({ ok: true });
});

/**
 * Merge units into a batch at a weighted average cost, so stock value stays
 * right when the same batch comes in again at a different rate.
 * (SQLite reads the old qty and cost_unit in every SET expression.)
 */
const mergeBatchStmt = (db: D1Database, batchId: string, units: number, costUnit: number) =>
  db
    .prepare("UPDATE pharmacy_batches SET cost_unit = CASE WHEN qty + ? > 0 THEN ROUND((qty * cost_unit + ? * ?) / (qty + ?), 4) ELSE ? END, qty = qty + ? WHERE id = ?")
    .bind(units, units, costUnit, units, costUnit, units, batchId);

/**
 * Add stock to one medicine without a supplier bill (opening stock, stock
 * found on counting). Adding stock without a bill is the admin's call.
 */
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
  if (!isAdmin(c)) throw new ApiError(403, "Only the admin can add stock without a supplier bill. Use Purchase entry.");
  const db = c.env.DB;
  const me = c.get("user");
  const item = await db.prepare("SELECT * FROM pharmacy_items WHERE id = ?").bind(c.req.param("id")).first<ItemRow>();
  if (!item) throw new ApiError(404, "Medicine not found");
  if (!notExpired(body.expiry)) throw new ApiError(422, `Batch ${body.batch} is already expired`);
  const ts = nowIso();
  // Unrounded, so pack MRP ÷ units × units gives back the pack MRP exactly.
  const mrpUnit = body.mrpPack / item.pack_size;
  const costUnit = r4(body.costPack / item.pack_size);
  const existing = await db
    .prepare("SELECT id FROM pharmacy_batches WHERE item_id = ? AND batch = ? AND expiry = ? AND abs(mrp_unit - ?) < 0.005")
    .bind(item.id, body.batch, body.expiry, mrpUnit)
    .first<{ id: string }>();
  const bid = existing?.id ?? newId("bat");
  await db.batch([
    existing
      ? body.costPack > 0
        ? mergeBatchStmt(db, bid, body.qty, costUnit)
        : db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(body.qty, bid)
      : db
          .prepare("INSERT INTO pharmacy_batches (id, item_id, batch, expiry, mrp_unit, cost_unit, gst_rate, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(bid, item.id, body.batch, body.expiry, mrpUnit, costUnit, item.gst_rate, body.qty, ts),
    db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, note, user_id) VALUES (?, ?, ?, ?, 'opening', ?, ?)").bind(ts, item.id, bid, body.qty, body.note || "Opening stock", me.id),
    db.prepare("UPDATE pharmacy_items SET mrp = ?, updated_at = ? WHERE id = ?").bind(body.mrpPack, ts, item.id),
    auditStmt(db, me.id, "stock_add", "pharmacy", bid, { item: item.name, qty: body.qty }),
  ]);
  return c.json({ ok: true, batchId: bid }, 201);
});

// ─── Stock by Excel: import, download, clear ──────────────────────────────
// The owner's simple flow: download the stock as Excel (also the backup and
// the template), fill it, import it (add to the stock, or replace all stock),
// and when starting over, clear the stock (all to zero, or delete the list).

/** Counting unit for each form (same as the portal's UNIT_FOR). */
const UNIT_FOR: Record<string, string> = { tablet: "tab", capsule: "cap", syrup: "bottle", suspension: "bottle", injection: "vial", cream: "tube", ointment: "tube", gel: "tube", drops: "bottle", powder: "sachet", inhaler: "inhaler", other: "unit" };
const nameKey = (name: string, strength: string) => `${name.toLowerCase()}|${strength.toLowerCase()}`;
const mmyy = (e: string) => `${e.slice(5, 7)}/${e.slice(2, 4)}`;

/**
 * A medicine that was ever used in a sale, purchase, return, order or stock
 * count (SQL on `i`). Such a medicine is never deleted, so old bills, GST
 * returns and the stock ledger stay valid; "delete" only hides it.
 */
const USED_SQL = `(EXISTS (SELECT 1 FROM pharmacy_sale_lines x WHERE x.item_id = i.id)
  OR EXISTS (SELECT 1 FROM pharmacy_purchase_lines x WHERE x.item_id = i.id)
  OR EXISTS (SELECT 1 FROM pharmacy_batches x WHERE x.item_id = i.id AND x.purchase_id IS NOT NULL)
  OR EXISTS (SELECT 1 FROM pharmacy_moves x WHERE x.item_id = i.id AND x.kind NOT IN ('opening', 'adjust', 'expired', 'reset'))
  OR EXISTS (SELECT 1 FROM pharmacy_purchase_returns r, json_each(r.lines) j WHERE json_extract(j.value, '$.itemId') = i.id)
  OR EXISTS (SELECT 1 FROM pharmacy_orders o, json_each(o.lines) j WHERE json_extract(j.value, '$.itemId') = i.id)
  OR EXISTS (SELECT 1 FROM stock_counts s, json_each(s.lines) j WHERE json_extract(j.value, '$.itemId') = i.id))`;

/** What is in stock now: batches with qty > 0, units, strips and value at MRP. */
const STOCK_NOW_SQL = `SELECT COUNT(*) AS batches, COALESCE(SUM(b.qty), 0) AS units, COALESCE(SUM(b.qty * 1.0 / MAX(1, i.pack_size)), 0) AS strips,
  COALESCE(SUM(b.qty * b.mrp_unit), 0) AS value FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE b.qty > 0`;
type StockNow = { batches: number; units: number; strips: number; value: number };
const stockNowView = (s: StockNow | null | undefined) => ({ batches: s?.batches ?? 0, units: s?.units ?? 0, strips: Math.round(s?.strips ?? 0), value: r2(s?.value ?? 0) });

/**
 * Every batch in stock to 0, one 'reset' move per batch (set-based: two
 * statements however big the stock is). Run inside a db.batch so a sale in
 * between can't be lost.
 */
const zeroStockStmts = (db: D1Database, ts: string, note: string, userId: string) => [
  db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, note, user_id) SELECT ?, item_id, id, -qty, 'reset', ?, ? FROM pharmacy_batches WHERE qty > 0").bind(ts, note, userId),
  db.prepare("UPDATE pharmacy_batches SET qty = 0 WHERE qty > 0"),
];

const importRow = z.object({
  /** Row number in the spreadsheet, for messages ("Row 12: …"). */
  line: z.number().int().min(1).max(1_000_000).optional(),
  name: z.string().trim().min(2).max(120),
  strength: z.string().trim().max(40).default(""),
  // Left out = keep what the medicine has (a new medicine gets the usual default).
  generic: z.string().trim().max(160).optional(),
  form: z.enum(FORMS).optional(),
  packSize: z.number().int().min(1).max(1000).optional(),
  unit: z.string().trim().max(12).optional(),
  manufacturer: z.string().trim().max(80).optional(),
  hsn: z.string().trim().regex(/^\d{4,8}$/, "HSN is 4–8 digits").optional(),
  gstRate: z
    .number()
    .refine((n) => [0, 5, 12, 18, 28].includes(n), "GST rate must be 0, 5, 12, 18 or 28")
    .optional(),
  mrp: z.number().min(0).max(1_000_000).nullable().optional(), // per strip / pack
  schedule: z.enum(SCHEDULES).optional(),
  reorderLevel: z.number().int().min(0).max(100_000).optional(), // units (older callers)
  reorderStrips: z.number().min(0).max(100_000).optional(), // strips (the Excel template)
  rack: z.string().trim().max(20).optional(),
  active: z.boolean().optional(),
  boxStrips: z.number().int().min(1).max(1000).optional(),
  batch: z.string().trim().max(30).optional(),
  expiry: month.optional(),
  /** Stock in units (tablets), or in strips with qtyUnit 'strip'. */
  qty: z.number().int().min(0).max(1_000_000).optional(),
  /** Stock in strips / packs (+ loose tablets): the template's "Stock (strips)" and "Loose". */
  strips: z.number().int().min(0).max(100_000).optional(),
  loose: z.number().int().min(0).max(100_000).optional(),
  costPack: z.number().min(0).max(1_000_000).optional(),
  // The company's barcode (EAN-13 / GTIN) from the stock list.
  barcode: z.string().trim().max(300).optional(),
});
type ImportRow = z.infer<typeof importRow>;

/**
 * Bulk import from a spreadsheet (Excel .xlsx or CSV, read in the browser).
 *
 * - Matching: the company barcode first, then name + strength (not case-sensitive);
 *   a row without strength takes the only medicine of that name, if there is one.
 *   Values given in the file (MRP, pack, box, GST, HSN, company, …) update the
 *   medicine; a medicine in the file is shown again if it was hidden.
 * - Stock (admin only): strips × pack + loose, or `qty` in units (older callers;
 *   qtyUnit 'strip' reads it as strips). Needs batch, expiry and MRP. Expired
 *   rows and rows expiring this month get no stock (a warning each).
 *   The same batch (number, expiry, MRP) already in stock gets the qty added.
 * - mode 'replace' (admin): all stock to 0 first, in the same transaction, then
 *   the file's stock; the browser sends `continues: true` on the later parts of
 *   the same file so only the first part zeroes.
 * - dryRun: nothing is written; the counts, warnings and per-row result are the
 *   preview.
 * Every medicine in the file gets its STRIP and BOX QR codes; `itemIds` (in file
 * order) is what the "Print QR labels" button prints.
 */
pharmacyRoutes.post("/import", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      // D1 allows ~1,000 queries per request; the browser sends 100 rows at a time.
      rows: z.array(importRow).min(1).max(200),
      mode: z.enum(["add", "replace"]).default("add"),
      qtyUnit: z.enum(["unit", "strip"]).default("unit"),
      continues: z.boolean().default(false),
      dryRun: z.boolean().default(false),
    }),
  );
  const db = c.env.DB;
  const me = c.get("user");
  const admin = isAdmin(c);
  if (body.mode === "replace" && !admin) throw new ApiError(403, "Only the admin can replace the stock");
  const ts = nowIso();
  const warnings: string[] = [];
  const at = (r: ImportRow) => (r.line ? `Row ${r.line}` : r.name);

  // ── Read what is needed in three queries ──
  const names = [...new Set(body.rows.map((r) => r.name.toLowerCase()))];
  const codeOf = new Map<ImportRow, string>();
  for (const r of body.rows) {
    if (!r.barcode) continue;
    const k = codeKey(r.barcode);
    if (k.length < 4 || isOwnCode(k)) warnings.push(`${at(r)}: barcode "${r.barcode}" can't be used`);
    else codeOf.set(r, k);
  }
  const [{ results: byNameRows }, { results: byCodeRows }] = await Promise.all([
    db.prepare("SELECT * FROM pharmacy_items WHERE lower(name) IN (SELECT value FROM json_each(?))").bind(JSON.stringify(names)).all<ItemRow>(),
    codeOf.size
      ? db
          .prepare("SELECT bc.code AS bc_code, i.* FROM pharmacy_barcodes bc JOIN pharmacy_items i ON i.id = bc.item_id WHERE bc.code IN (SELECT value FROM json_each(?))")
          .bind(JSON.stringify([...new Set(codeOf.values())]))
          .all<ItemRow & { bc_code: string }>()
      : Promise.resolve({ results: [] as (ItemRow & { bc_code: string })[] }),
  ]);
  const strip = ({ bc_code: _, ...i }: ItemRow & { bc_code: string }) => i as ItemRow;
  const byName = new Map(byNameRows.map((i) => [nameKey(i.name, i.strength), i]));
  // A file without a Strength column still finds "Pregabid 75" when only one medicine has that name.
  const onlyByName = new Map<string, ItemRow | null>();
  for (const i of byNameRows) onlyByName.set(i.name.toLowerCase(), onlyByName.has(i.name.toLowerCase()) ? null : i);
  const byCode = new Map(byCodeRows.map((i) => [i.bc_code, strip(i)]));
  const existingIds = [...new Set([...byNameRows, ...byCodeRows].map((i) => i.id))];
  const { results: batchRows } = existingIds.length
    ? await db.prepare("SELECT * FROM pharmacy_batches WHERE item_id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(existingIds)).all<BatchRow>()
    : { results: [] as BatchRow[] };

  // ── Plan ──
  type Plan = { item: ItemRow; isNew: boolean; changed: boolean; links: Set<string> };
  const plans = new Map<string, Plan>(); // item id → plan
  const planByName = new Map<string, Plan>();
  const planByCode = new Map<string, Plan>();
  const codeOwner = new Map<string, { itemId: string; name: string }>();
  type BatchPlan = { id: string; itemId: string; batch: string; expiry: string; mrpUnit: number; costUnit: number; gstRate: number; units: number; isNew: boolean; costGiven: boolean };
  const batchPlans: BatchPlan[] = [];
  const rowsOut: { line: number | null; itemId: string; status: "new" | "update"; pack: number; units: number; stock: boolean }[] = [];
  const zeroing = body.mode === "replace" && !body.continues;
  let skipped = 0;
  let adminWarned = false;

  for (const r of body.rows) {
    const code = codeOf.get(r);
    const key = nameKey(r.name, r.strength);
    // 1. Company barcode, 2. name + strength (or the name alone when the file has no strength
    // and only one medicine has that name), 3. earlier in this file, else a new medicine.
    const byBarcode = code ? (byCode.get(code) ?? null) : null;
    const known = byBarcode ?? byName.get(key) ?? (r.strength ? null : (onlyByName.get(r.name.toLowerCase()) ?? null));
    let plan: Plan | undefined = known ? plans.get(known.id) : ((code ? planByCode.get(code) : undefined) ?? planByName.get(key));
    if (!plan) {
      if (known) plan = { item: { ...known }, isNew: false, changed: false, links: new Set() };
      else {
        const form = r.form ?? "tablet";
        const tabs = form === "tablet" || form === "capsule";
        const pack = r.packSize ?? (tabs ? 10 : 1);
        if (r.packSize == null && tabs && (r.mrp != null || r.strips || r.qty)) warnings.push(`${at(r)}: ${r.name}: no Pack given, 10 per strip used`);
        plan = {
          item: {
            id: newId("itm"),
            name: r.name,
            generic: r.generic ?? "",
            strength: r.strength,
            form,
            pack_size: pack,
            unit: r.unit || UNIT_FOR[form] || "tab",
            manufacturer: r.manufacturer ?? "",
            hsn: r.hsn ?? "3004",
            gst_rate: r.gstRate ?? 12,
            mrp: r.mrp ?? null,
            schedule: r.schedule ?? "",
            reorder_level: 0,
            rack: r.rack ?? "",
            active: r.active === false ? 0 : 1,
            box_strips: r.boxStrips ?? 10,
            created_at: ts,
          },
          isNew: true,
          changed: false,
          links: new Set(),
        };
      }
      plans.set(plan.item.id, plan);
    }
    planByName.set(key, plan);
    if (code) planByCode.set(code, plan);
    const it = plan.item;
    const p = plan;
    if (byBarcode && nameKey(byBarcode.name, byBarcode.strength) !== key) {
      warnings.push(`${at(r)}: "${r.name}" matched ${[byBarcode.name, byBarcode.strength].filter(Boolean).join(" ")} by its barcode`);
    }
    // Values from the file win (only the ones given).
    const set = <K extends keyof ItemRow>(k: K, v: ItemRow[K] | undefined | null) => {
      if (v === undefined || v === null || it[k] === v) return;
      it[k] = v;
      p.changed = true;
    };
    set("generic", r.generic || undefined);
    if (r.form) {
      set("form", r.form);
      if (!r.unit) set("unit", UNIT_FOR[r.form] ?? it.unit);
    }
    set("unit", r.unit || undefined);
    set("pack_size", r.packSize);
    set("manufacturer", r.manufacturer || undefined);
    set("hsn", r.hsn);
    set("gst_rate", r.gstRate);
    set("mrp", r.mrp ?? undefined);
    set("schedule", r.schedule || undefined);
    set("rack", r.rack || undefined);
    set("box_strips", r.boxStrips);
    const pack = Math.max(1, it.pack_size);
    if (r.reorderStrips != null) set("reorder_level", Math.round(r.reorderStrips * pack));
    else set("reorder_level", r.reorderLevel);
    // A medicine in the file is in use again (it may have been hidden by "Delete all medicines").
    if (r.active !== false) set("active", 1);

    if (code) {
      const owner = codeOwner.get(code);
      if (owner && owner.itemId !== it.id) warnings.push(`${at(r)}: barcode ${code} is also on ${owner.name} in this file; kept there`);
      else if (!byBarcode) {
        codeOwner.set(code, { itemId: it.id, name: r.name });
        p.links.add(code);
      }
    }

    // Stock for this row.
    const units = r.strips != null || r.loose != null ? (r.strips ?? 0) * pack + (r.loose ?? 0) : r.qty != null ? (body.qtyUnit === "strip" ? r.qty * pack : r.qty) : 0;
    const out = { line: r.line ?? null, itemId: it.id, status: p.isNew ? ("new" as const) : ("update" as const), pack, units, stock: false };
    rowsOut.push(out);
    if (units <= 0) continue;
    const mrpPack = r.mrp ?? it.mrp;
    if (!admin) {
      skipped++;
      if (!adminWarned) warnings.push("Stock was not added: only the admin can import stock. The medicines are saved.");
      adminWarned = true;
      continue;
    }
    const batch = r.batch;
    const expiry = r.expiry;
    if (!batch || !expiry || !mrpPack) {
      skipped++;
      warnings.push(`${at(r)}: ${r.name}: stock not added, it needs ${[!batch && "Batch", !expiry && "Expiry", !mrpPack && "MRP"].filter(Boolean).join(", ")}`);
      continue;
    }
    if (!sellable(expiry)) {
      skipped++;
      warnings.push(`${at(r)}: ${r.name} batch ${batch} ${notExpired(expiry) ? "expires this month" : "is expired"} (${mmyy(expiry)}): no stock added`);
      continue;
    }
    // Unrounded, so pack MRP ÷ units × units gives back the pack MRP exactly.
    const mrpUnit = mrpPack / pack;
    const costUnit = r4((r.costPack ?? 0) / pack);
    const same = (itemId: string, b: string, e: string, mu: number) => itemId === it.id && b.toUpperCase() === batch.toUpperCase() && e === expiry && Math.abs(mu - mrpUnit) < 0.005;
    const planned = batchPlans.find((b) => same(b.itemId, b.batch, b.expiry, b.mrpUnit));
    if (planned) {
      planned.units += units;
      if (r.costPack != null) (planned.costUnit = costUnit), (planned.costGiven = true);
    } else {
      const old = batchRows.find((b) => same(b.item_id, b.batch, b.expiry, b.mrp_unit));
      batchPlans.push({ id: old?.id ?? newId("bat"), itemId: it.id, batch: old?.batch ?? batch, expiry, mrpUnit: old?.mrp_unit ?? mrpUnit, costUnit, gstRate: it.gst_rate, units, isNew: !old, costGiven: r.costPack != null });
    }
    out.stock = true;
  }

  const allPlans = [...plans.values()];
  const itemIds = [...new Set(rowsOut.map((r) => r.itemId))];
  const createdIds = itemIds.filter((id) => plans.get(id)!.isNew);
  const units = batchPlans.reduce((s, b) => s + b.units, 0);
  const strips = r2(batchPlans.reduce((s, b) => s + b.units / Math.max(1, plans.get(b.itemId)!.item.pack_size), 0));
  const value = r2(batchPlans.reduce((s, b) => s + b.units * b.mrpUnit, 0));
  const zeroNow = zeroing ? stockNowView(await db.prepare(STOCK_NOW_SQL).first<StockNow>()) : null;
  const summary = {
    created: createdIds.length,
    updated: itemIds.length - createdIds.length,
    stocked: batchPlans.length,
    units,
    strips,
    value,
    skipped,
    zeroed: zeroNow,
    warnings: warnings.slice(0, 200),
    itemIds,
    createdIds,
  };
  if (body.dryRun) return c.json({ ...summary, dryRun: true, linked: 0, qrReady: 0, rows: rowsOut });

  // ── Write: one transaction for this part of the file ──
  const stmts: D1PreparedStatement[] = [];
  if (zeroing) stmts.push(...zeroStockStmts(db, ts, `Stock replaced by Excel import (${me.name})`, me.id));
  for (const pl of allPlans) {
    const i = pl.item;
    if (pl.isNew) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO pharmacy_items (name, generic, strength, form, pack_size, unit, manufacturer, hsn, gst_rate, mrp, schedule, reorder_level, rack, active, box_strips, id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(i.name, i.generic, i.strength, i.form, i.pack_size, i.unit, i.manufacturer, i.hsn, i.gst_rate, i.mrp, i.schedule, i.reorder_level, i.rack, i.active, i.box_strips, i.id, ts, ts),
      );
    } else if (pl.changed) {
      stmts.push(
        db
          .prepare("UPDATE pharmacy_items SET generic = ?, form = ?, pack_size = ?, unit = ?, manufacturer = ?, hsn = ?, gst_rate = ?, mrp = ?, schedule = ?, reorder_level = ?, rack = ?, active = ?, box_strips = ?, updated_at = ? WHERE id = ?")
          .bind(i.generic, i.form, i.pack_size, i.unit, i.manufacturer, i.hsn, i.gst_rate, i.mrp, i.schedule, i.reorder_level, i.rack, i.active, i.box_strips, ts, i.id),
      );
    }
  }
  for (const b of batchPlans) {
    stmts.push(
      b.isNew
        ? db
            .prepare("INSERT INTO pharmacy_batches (id, item_id, batch, expiry, mrp_unit, cost_unit, gst_rate, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(b.id, b.itemId, b.batch, b.expiry, b.mrpUnit, b.costUnit, b.gstRate, b.units, ts)
        : b.costGiven
          ? mergeBatchStmt(db, b.id, b.units, b.costUnit)
          : db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(b.units, b.id),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, note, user_id) VALUES (?, ?, ?, ?, 'opening', 'Imported', ?)").bind(ts, b.itemId, b.id, b.units, me.id),
    );
  }
  // Company barcodes: INSERT OR IGNORE, so a code someone linked meanwhile stays where it is.
  const add = allPlans.flatMap((pl) => [...pl.links].map((k) => ({ c: k, i: pl.item.id })));
  if (add.length) {
    stmts.push(
      db
        .prepare("INSERT OR IGNORE INTO pharmacy_barcodes (code, item_id, pack_units, source, created_by, created_at) SELECT json_extract(value, '$.c'), json_extract(value, '$.i'), 0, 'mfr', ?, ? FROM json_each(?)")
        .bind(me.id, ts, JSON.stringify(add)),
    );
  }
  stmts.push(
    auditStmt(db, me.id, body.mode === "replace" ? "import_replace" : "import", "pharmacy", null, {
      rows: body.rows.length,
      created: summary.created,
      updated: summary.updated,
      stocked: batchPlans.length,
      units,
      skipped,
      zeroed: zeroNow,
      continues: body.continues || undefined,
    }),
  );
  let results: D1Result[];
  try {
    results = await db.batch(stmts);
  } catch (err) {
    if (/CHECK constraint|FOREIGN KEY/i.test(String(err))) throw new ApiError(409, "Stock changed while importing. Please import the file again.");
    throw err;
  }
  const linked = add.length ? (results[results.length - 2]?.meta.changes ?? 0) : 0;
  // STRIP and BOX QR codes for every medicine of the file (new ones, and older ones that had none).
  const own = await ensureOwnCodes(db, itemIds.map((itemId) => ({ itemId })), me.id);
  return c.json({ ...summary, linked, qrReady: own.size });
});

/**
 * All stock in the import format: every active medicine with its batches in
 * stock (one row per batch; a medicine without stock gets one row without a
 * batch). The browser writes it as dsp-stock-YYYY-MM-DD.xlsx.
 */
pharmacyRoutes.get("/stock/export", manage, async (c) => {
  const db = c.env.DB;
  const [{ results: items }, { results: batches }, { results: codes }] = await Promise.all([
    db.prepare("SELECT * FROM pharmacy_items WHERE active = 1 ORDER BY name, strength").all<ItemRow>(),
    db.prepare("SELECT b.* FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE i.active = 1 AND b.qty > 0 ORDER BY b.expiry, b.created_at").all<BatchRow>(),
    db.prepare("SELECT code, item_id FROM pharmacy_barcodes WHERE source = 'mfr' ORDER BY created_at, code").all<{ code: string; item_id: string }>(),
  ]);
  const byItem = new Map<string, BatchRow[]>();
  for (const b of batches) byItem.set(b.item_id, [...(byItem.get(b.item_id) ?? []), b]);
  const codeOfItem = new Map<string, string>();
  for (const r of codes) if (!codeOfItem.has(r.item_id)) codeOfItem.set(r.item_id, r.code);
  type ExportRow = { batchId: string | null; batch: string; expiry: string; strips: number | null; loose: number | null; units: number; mrp: number | null; rate: number | null };
  const rows = items.flatMap((i) => {
    const pack = Math.max(1, i.pack_size);
    const base = {
      itemId: i.id,
      name: i.name,
      salt: i.generic,
      strength: i.strength,
      form: i.form,
      pack,
      box: i.box_strips ?? 10,
      gstRate: i.gst_rate,
      hsn: i.hsn,
      company: i.manufacturer,
      schedule: i.schedule,
      rack: i.rack,
      // Strips, rounded up so the order list never starts later than before.
      reorderStrips: i.reorder_level ? Math.ceil(i.reorder_level / pack) : 0,
      barcode: codeOfItem.get(i.id) ?? "",
    };
    const bs = byItem.get(i.id) ?? [];
    if (!bs.length) return [{ ...base, batchId: null, batch: "", expiry: "", strips: null, loose: null, units: 0, mrp: i.mrp, rate: null } satisfies ExportRow];
    return bs.map((b): ExportRow & typeof base => ({
      ...base,
      batchId: b.id,
      batch: b.batch,
      expiry: b.expiry,
      strips: Math.floor(b.qty / pack),
      loose: b.qty % pack,
      units: b.qty,
      mrp: r2(b.mrp_unit * pack),
      rate: b.cost_unit ? r2(b.cost_unit * pack) : null,
    }));
  });
  return c.json({ date: istNow().date, rows, medicines: items.length, batches: batches.length });
});

async function clearPreview(db: D1Database) {
  const [stock, items, codes] = await Promise.all([
    db.prepare(STOCK_NOW_SQL).first<StockNow>(),
    db
      .prepare(
        `SELECT COUNT(*) AS medicines, COALESCE(SUM(i.active), 0) AS active, COALESCE(SUM(${USED_SQL}), 0) AS used,
                COALESCE(SUM(EXISTS (SELECT 1 FROM pharmacy_sale_lines x WHERE x.item_id = i.id)), 0) AS in_bills
         FROM pharmacy_items i`,
      )
      .first<{ medicines: number; active: number; used: number; in_bills: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM pharmacy_barcodes bc JOIN pharmacy_items i ON i.id = bc.item_id WHERE NOT ${USED_SQL}`).first<{ n: number }>(),
  ]);
  return {
    medicines: items?.medicines ?? 0,
    active: items?.active ?? 0,
    used: items?.used ?? 0,
    inBills: items?.in_bills ?? 0,
    deletable: (items?.medicines ?? 0) - (items?.used ?? 0),
    codesDeletable: codes?.n ?? 0,
    stock: stockNowView(stock),
  };
}

/** What "Clear stock" would touch. Admin only. */
pharmacyRoutes.get("/stock/clear/preview", manage, async (c) => {
  if (!isAdmin(c)) throw new ApiError(403, "Only the admin can clear the stock");
  return c.json(await clearPreview(c.env.DB));
});

/**
 * Clear the stock (admin only, confirmed by typing the word):
 * - zero: every batch in stock to 0 (one 'reset' move each); medicines, QR codes and history stay.
 * - delete: medicines never used in a sale, purchase, return, order or stock
 *   count are deleted with their batches, QR / barcodes and stock moves; used
 *   ones are hidden (inactive) with stock 0, so bills and GST reports stay valid.
 * One transaction; the counts returned are read inside it.
 */
pharmacyRoutes.post("/stock/clear", manage, async (c) => {
  const body = await readJson(c, z.object({ mode: z.enum(["zero", "delete"]), confirm: z.string().trim().max(20).default("") }));
  if (!isAdmin(c)) throw new ApiError(403, "Only the admin can clear the stock");
  const word = body.mode === "zero" ? "ZERO" : "DELETE";
  if (body.confirm.toUpperCase() !== word) throw new ApiError(422, `Type ${word} to confirm`);
  const db = c.env.DB;
  const me = c.get("user");
  const ts = nowIso();
  const before = await clearPreview(db);
  const stmts: D1PreparedStatement[] = [db.prepare(STOCK_NOW_SQL), ...zeroStockStmts(db, ts, `Stock cleared by ${me.name}`, me.id)];
  let del: string[] = [];
  let hide: string[] = [];
  if (body.mode === "delete") {
    const { results } = await db.prepare(`SELECT i.id, ${USED_SQL} AS used FROM pharmacy_items i`).all<{ id: string; used: number }>();
    del = results.filter((r) => !r.used).map((r) => r.id);
    hide = results.filter((r) => r.used).map((r) => r.id);
    const ids = JSON.stringify(del);
    stmts.push(
      db.prepare("UPDATE pharmacy_items SET active = 0, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))").bind(ts, JSON.stringify(hide)),
      db.prepare("DELETE FROM pharmacy_barcodes WHERE item_id IN (SELECT value FROM json_each(?))").bind(ids),
      db.prepare("DELETE FROM pharmacy_moves WHERE item_id IN (SELECT value FROM json_each(?))").bind(ids),
      db.prepare("DELETE FROM pharmacy_batches WHERE item_id IN (SELECT value FROM json_each(?))").bind(ids),
      db.prepare("DELETE FROM pharmacy_items WHERE id IN (SELECT value FROM json_each(?))").bind(ids),
    );
  }
  let results: D1Result[];
  try {
    results = await db.batch([...stmts, auditStmt(db, me.id, body.mode === "zero" ? "stock_zero" : "stock_delete_all", "pharmacy", null, { before, deleted: del.length, hidden: hide.length })]);
  } catch (err) {
    // A bill or purchase was saved for one of these medicines a moment ago (its batch is now in use).
    if (/FOREIGN KEY|CHECK constraint/i.test(String(err))) throw new ApiError(409, "Something was billed or bought just now. Please try again.");
    throw err;
  }
  const cleared = stockNowView((results[0]?.results as StockNow[] | undefined)?.[0]);
  return c.json({
    ok: true,
    mode: body.mode,
    cleared,
    deleted: body.mode === "delete" ? { medicines: del.length, codes: before.codesDeletable } : null,
    hidden: hide.length,
  });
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
      // Grand total printed on the supplier's bill, to catch a typing mistake in the lines.
      supplierTotal: z.number().min(0).max(100_000_000).optional(),
      confirmTotal: z.boolean().default(false),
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
            // What the scanner read for this line; linked to the medicine if the code is new.
            barcode: z.string().trim().max(300).optional(),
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
    // Both per pack: what we pay for one pack with GST can't be above what the patient pays for it.
    const paidPack = r2(l.ratePack * (1 - l.discountPct / 100) * (1 + l.gstRate / 100));
    if (paidPack > l.mrpPack + 0.005) throw new ApiError(422, `${item.name}: purchase rate with GST (₹${paidPack} a pack) is above the MRP (₹${l.mrpPack}). Check the rate and MRP.`);
    const lineTaxable = r2(l.ratePack * l.packs * (1 - l.discountPct / 100));
    const lineGst = r2((lineTaxable * l.gstRate) / 100);
    taxable += lineTaxable;
    gst += lineGst;
    const units = Math.round((l.packs + l.freePacks) * item.pack_size);
    // Free goods lower the real cost per unit.
    const costUnit = r4(lineTaxable / units);
    const mrpUnit = l.mrpPack / item.pack_size;
    const existing = await db
      .prepare("SELECT id FROM pharmacy_batches WHERE item_id = ? AND batch = ? AND expiry = ? AND abs(mrp_unit - ?) < 0.005")
      .bind(item.id, l.batch, l.expiry, mrpUnit)
      .first<{ id: string }>();
    const bid = existing?.id ?? newId("bat");
    stmts.push(
      existing
        ? mergeBatchStmt(db, bid, units, costUnit)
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
  const total = r2(taxable + gst);
  if (body.supplierTotal != null && Math.abs(body.supplierTotal - total) > 1 && !body.confirmTotal) {
    throw new ApiError(409, `The supplier's bill says ₹${body.supplierTotal} but the lines add up to ₹${total}. Check the lines, or confirm to save anyway.`, "total_mismatch");
  }
  stmts.unshift(
    db
      .prepare("INSERT INTO pharmacy_purchases (id, supplier_id, invoice_no, invoice_date, order_id, taxable, gst, total, supplier_total, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, body.supplierId, body.invoiceNo, body.invoiceDate, body.orderId ?? null, r2(taxable), r2(gst), total, body.supplierTotal ?? null, body.note ?? null, me.id, ts),
  );
  if (body.orderId) stmts.push(db.prepare("UPDATE pharmacy_orders SET status = 'received', updated_at = ? WHERE id = ?").bind(ts, body.orderId));
  // Scanned codes not linked yet are linked with the purchase; a code on another medicine is left alone and reported.
  const codes = new Map<string, string>();
  for (const l of body.lines) {
    const key = l.barcode ? codeKey(l.barcode) : "";
    if (key.length >= 4 && !isOwnCode(key) && !codes.has(key)) codes.set(key, l.itemId);
  }
  const taken = new Map((await codesTaken(db, [...codes.keys()])).map((t) => [t.code, t]));
  const barcodeWarnings: string[] = [];
  let linked = 0;
  for (const [key, itemId] of codes) {
    const t = taken.get(key);
    if (!t) (stmts.push(linkStmt(db, key, itemId, me.id, ts)), linked++);
    else if (t.item_id !== itemId) barcodeWarnings.push(`Barcode ${key} is linked to ${t.name}, not changed`);
  }
  stmts.push(auditStmt(db, me.id, "purchase", "pharmacy", id, { invoice: body.invoiceNo, lines: body.lines.length, total, supplierTotal: body.supplierTotal, barcodesLinked: linked || undefined }));
  await db.batch(stmts);
  return c.json({ id, total, linked, barcodeWarnings }, 201);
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

/** One supplier bill with its batches and what is left of each (for a cancel or a return to the supplier). */
pharmacyRoutes.get("/purchases/:id", manage, async (c) => {
  const db = c.env.DB;
  const p = await db.prepare("SELECT p.*, s.name AS supplier_name FROM pharmacy_purchases p JOIN pharmacy_suppliers s ON s.id = p.supplier_id WHERE p.id = ?").bind(c.req.param("id")).first<any>();
  if (!p) throw new ApiError(404, "Purchase not found");
  const { results: lines } = await db
    .prepare(
      `SELECT l.*, i.name, i.strength, i.unit, i.pack_size, b.batch, b.expiry, b.qty AS batch_qty, b.cost_unit
       FROM pharmacy_purchase_lines l JOIN pharmacy_items i ON i.id = l.item_id JOIN pharmacy_batches b ON b.id = l.batch_id WHERE l.purchase_id = ? ORDER BY l.rowid`,
    )
    .bind(p.id)
    .all();
  return c.json({ purchase: p, lines });
});

/**
 * Cancel a supplier bill entered by mistake. Only while none of its stock has
 * been sold or moved; after that, make a return to the supplier instead.
 */
pharmacyRoutes.post("/purchases/:id/cancel", manage, async (c) => {
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3, "Write the reason").max(200) }));
  const db = c.env.DB;
  const me = c.get("user");
  const p = await db.prepare("SELECT * FROM pharmacy_purchases WHERE id = ?").bind(c.req.param("id")).first<{ id: string; status: string; invoice_no: string }>();
  if (!p) throw new ApiError(404, "Purchase not found");
  if (p.status === "cancelled") throw new ApiError(409, "Already cancelled");
  const { results: ins } = await db
    .prepare(
      `SELECT m.batch_id, m.item_id, SUM(m.qty) AS units, MIN(m.id) AS first_move,
              (SELECT COALESCE(SUM(l.taxable), 0) FROM pharmacy_purchase_lines l WHERE l.purchase_id = ? AND l.batch_id = m.batch_id) AS taxable
       FROM pharmacy_moves m WHERE m.kind = 'purchase' AND m.ref_id = ? GROUP BY m.batch_id, m.item_id`,
    )
    .bind(p.id, p.id)
    .all<{ batch_id: string; item_id: string; units: number; first_move: number; taxable: number }>();
  for (const b of ins) {
    const moved = await db
      .prepare("SELECT 1 FROM pharmacy_moves WHERE batch_id = ? AND id > ? AND NOT (kind = 'purchase' AND ref_id = ?) LIMIT 1")
      .bind(b.batch_id, b.first_move, p.id)
      .first();
    const left = await db.prepare("SELECT qty FROM pharmacy_batches WHERE id = ?").bind(b.batch_id).first<{ qty: number }>();
    if (moved || !left || left.qty < b.units) throw new ApiError(409, "Some of this stock has already been sold or moved. Make a return to the supplier instead.");
  }
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [
    db.prepare("UPDATE pharmacy_purchases SET status = 'cancelled', note = trim(COALESCE(note, '') || ' [Cancelled: ' || ? || ']') WHERE id = ? AND status = 'active'").bind(body.reason, p.id),
    assertChanged(db),
  ];
  for (const b of ins) {
    const costUnit = b.units ? b.taxable / b.units : 0;
    stmts.push(
      // Undo the weighted average cost for the stock that stays.
      db
        .prepare("UPDATE pharmacy_batches SET cost_unit = CASE WHEN qty - ? > 0 THEN MAX(0, ROUND((qty * cost_unit - ? * ?) / (qty - ?), 4)) ELSE cost_unit END, qty = qty - ? WHERE id = ?")
        .bind(b.units, b.units, costUnit, b.units, b.units, b.batch_id),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'purchase_cancel', ?, ?, ?)").bind(ts, b.item_id, b.batch_id, -b.units, p.id, `${p.invoice_no} cancelled`, me.id),
    );
  }
  stmts.push(auditStmt(db, me.id, "purchase_cancel", "pharmacy", p.id, body));
  try {
    await db.batch(stmts);
  } catch (err) {
    if (isGuardError(err)) throw new ApiError(409, "Already cancelled");
    if (/CHECK constraint/i.test(String(err))) throw new ApiError(409, "Stock changed meanwhile. Please try again.");
    throw err;
  }
  return c.json({ ok: true });
});

// ─── Returns to the supplier (debit notes) ────────────────────────────────

pharmacyRoutes.post("/purchase-returns", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      supplierId: z.string(),
      purchaseId: z.string().optional(),
      lines: z.array(z.object({ batchId: z.string(), qty: z.number().int().min(1).max(1_000_000) })).min(1).max(100),
      reason: z.string().trim().min(3, "Write the reason (expiry, breakage, wrong item…)").max(200),
    }),
  );
  const db = c.env.DB;
  const me = c.get("user");
  const sup = await db.prepare("SELECT id, name FROM pharmacy_suppliers WHERE id = ?").bind(body.supplierId).first<{ id: string; name: string }>();
  if (!sup) throw new ApiError(422, "Choose a supplier");
  if (body.purchaseId) {
    const p = await db.prepare("SELECT supplier_id, status FROM pharmacy_purchases WHERE id = ?").bind(body.purchaseId).first<{ supplier_id: string; status: string }>();
    if (!p || p.supplier_id !== sup.id) throw new ApiError(422, "That purchase is not from this supplier");
    if (p.status !== "active") throw new ApiError(409, "That purchase is cancelled");
  }
  const qty = new Map<string, number>();
  for (const l of body.lines) qty.set(l.batchId, (qty.get(l.batchId) ?? 0) + l.qty);
  const out: { batchId: string; itemId: string; name: string; batch: string; expiry: string; qty: number; rate: number; gstRate: number; taxable: number; amount: number }[] = [];
  for (const [batchId, q] of qty) {
    const b = await db.prepare("SELECT b.*, i.name, i.strength FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE b.id = ?").bind(batchId).first<BatchRow & { name: string; strength: string }>();
    if (!b) throw new ApiError(422, "Batch not found");
    if (q > b.qty) throw new ApiError(422, `Only ${b.qty} of ${b.name} batch ${b.batch} in stock`);
    // Valued at what we paid (cost before GST, plus GST).
    const taxable = r2(b.cost_unit * q);
    out.push({ batchId, itemId: b.item_id, name: [b.name, b.strength].filter(Boolean).join(" "), batch: b.batch, expiry: b.expiry, qty: q, rate: b.cost_unit, gstRate: b.gst_rate, taxable, amount: r2(taxable * (1 + b.gst_rate / 100)) });
  }
  const total = r2(out.reduce((s, o) => s + o.amount, 0));
  const id = newId("dn");
  const number = await nextNumber(db, "DN");
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("INSERT INTO pharmacy_purchase_returns (id, number, supplier_id, purchase_id, date, lines, total, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, number, sup.id, body.purchaseId ?? null, istNow().date, JSON.stringify(out), total, body.reason, me.id, ts),
    ...out.flatMap((o) => [
      // CHECK (qty >= 0) fails the whole note if the stock was sold meanwhile.
      db.prepare("UPDATE pharmacy_batches SET qty = qty - ? WHERE id = ?").bind(o.qty, o.batchId),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'purchase_return', ?, ?, ?)").bind(ts, o.itemId, o.batchId, -o.qty, id, `${number} to ${sup.name}`, me.id),
    ]),
    auditStmt(db, me.id, "purchase_return", "pharmacy", id, { number, supplier: sup.name, total, reason: body.reason }),
  ];
  try {
    await batchWithNumber(db, stmts, "DN", number);
  } catch (err) {
    if (/CHECK constraint/i.test(String(err))) throw new ApiError(409, "Stock changed meanwhile. Please try again.");
    throw err;
  }
  return c.json({ id, number, total }, 201);
});

pharmacyRoutes.get("/purchase-returns", manage, async (c) => {
  const { from, to } = range(c);
  const { results } = await c.env.DB.prepare("SELECT r.*, s.name AS supplier_name FROM pharmacy_purchase_returns r JOIN pharmacy_suppliers s ON s.id = r.supplier_id WHERE r.date BETWEEN ? AND ? ORDER BY r.created_at DESC")
    .bind(from, to)
    .all<any>();
  return c.json({ returns: results.map((r) => ({ ...r, lines: JSON.parse(r.lines) })) });
});

// ─── Stock adjustment (damaged, expired, counting difference) ─────────────

/** Pharmacy staff can only take stock out (with a reason); adding stock this way is the admin's call. */
pharmacyRoutes.post("/adjust", manage, async (c) => {
  const body = await readJson(c, z.object({ batchId: z.string(), qty: z.number().int().min(-100_000).max(100_000).refine((n) => n !== 0), kind: z.enum(["adjust", "expired"]), note: z.string().trim().min(3, "Write the reason").max(200) }));
  if (body.qty > 0 && !isAdmin(c)) throw new ApiError(403, "Only the admin can add stock by adjustment. Use Purchase entry for new stock.");
  const db = c.env.DB;
  const b = await db.prepare("SELECT * FROM pharmacy_batches WHERE id = ?").bind(body.batchId).first<BatchRow>();
  if (!b) throw new ApiError(404, "Batch not found");
  if (b.qty + body.qty < 0) throw new ApiError(422, `Only ${b.qty} in this batch`);
  const ts = nowIso();
  try {
    await db.batch([
      db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(body.qty, b.id),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, note, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(ts, b.item_id, b.id, body.qty, body.kind, body.note, c.get("user").id),
      auditStmt(db, c.get("user").id, "stock_adjust", "pharmacy", b.id, body),
    ]);
  } catch (err) {
    if (/CHECK constraint/i.test(String(err))) throw new ApiError(409, "Stock changed meanwhile. Please try again.");
    throw err;
  }
  return c.json({ ok: true });
});

// ─── Physical stock count (stock-taking by scanning) ──────────────────────
// Staff count the shelf batch by batch; the count keeps, per batch, what was
// counted and what the system showed at that moment. Applying it adjusts only
// the counted batches by (counted − system), so bills made during the count
// don't disturb it. Batches not counted are left as they are.

type CountLine = { batchId: string; itemId: string; counted: number; system: number };

async function countView(db: D1Database, id: string) {
  const sc = await db
    .prepare("SELECT sc.*, u.name AS created_name, a.name AS applied_name FROM stock_counts sc LEFT JOIN users u ON u.id = sc.created_by LEFT JOIN users a ON a.id = sc.applied_by WHERE sc.id = ?")
    .bind(id)
    .first<{ id: string; status: string; note: string | null; lines: string; created_at: string; created_name: string | null; applied_at: string | null; applied_name: string | null }>();
  if (!sc) throw new ApiError(404, "Stock count not found");
  const lines = JSON.parse(sc.lines) as CountLine[];
  type B = { id: string; batch: string; expiry: string; qty: number; cost_unit: number; mrp_unit: number; item_id: string; name: string; strength: string; unit: string; form: string; pack_size: number };
  const { results } = lines.length
    ? await db
        .prepare("SELECT b.id, b.batch, b.expiry, b.qty, b.cost_unit, b.mrp_unit, i.id AS item_id, i.name, i.strength, i.unit, i.form, i.pack_size FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE b.id IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(lines.map((l) => l.batchId)))
        .all<B>()
    : { results: [] as B[] };
  const by = new Map(results.map((b) => [b.id, b]));
  const out = lines.map((l) => {
    const b = by.get(l.batchId);
    const diff = l.counted - l.system;
    return {
      batchId: l.batchId,
      itemId: l.itemId,
      name: b?.name ?? "?",
      strength: b?.strength ?? "",
      unit: b?.unit ?? "",
      form: b?.form ?? "",
      packSize: b?.pack_size ?? 1,
      batch: b?.batch ?? "?",
      expiry: b?.expiry ?? "",
      system: l.system,
      counted: l.counted,
      current: b?.qty ?? 0,
      diff,
      costUnit: b?.cost_unit ?? 0,
      // Valued at cost (before GST), like the stock report.
      value: r2(diff * (b?.cost_unit ?? 0)),
    };
  });
  const sum = (f: (l: (typeof out)[number]) => number) => r2(out.reduce((s, l) => s + f(l), 0));
  return {
    count: { id: sc.id, status: sc.status, note: sc.note, createdAt: sc.created_at, createdName: sc.created_name, appliedAt: sc.applied_at, appliedName: sc.applied_name },
    lines: out,
    totals: {
      lines: out.length,
      shortUnits: sum((l) => Math.max(0, -l.diff)),
      shortValue: sum((l) => (l.diff < 0 ? -l.value : 0)),
      excessUnits: sum((l) => Math.max(0, l.diff)),
      excessValue: sum((l) => (l.diff > 0 ? l.value : 0)),
      netValue: sum((l) => l.value),
    },
  };
}

pharmacyRoutes.get("/stock-counts", manage, async (c) => {
  const status = c.req.query("status");
  const { results } = await c.env.DB.prepare(
    `SELECT sc.id, sc.status, sc.note, sc.created_at, sc.applied_at, json_array_length(sc.lines) AS lines, u.name AS created_name
     FROM stock_counts sc LEFT JOIN users u ON u.id = sc.created_by WHERE (? = '' OR sc.status = ?) ORDER BY sc.created_at DESC LIMIT 30`,
  )
    .bind(status ?? "", status ?? "")
    .all();
  return c.json({ counts: results });
});

/** Start a count, or carry on with the one already open (one count at a time). */
pharmacyRoutes.post("/stock-counts", manage, async (c) => {
  const body = await readJson(c, z.object({ note: z.string().trim().max(200).optional() }));
  const db = c.env.DB;
  const open = await db.prepare("SELECT id FROM stock_counts WHERE status = 'open' ORDER BY created_at DESC LIMIT 1").first<{ id: string }>();
  if (open) return c.json({ id: open.id, existing: true });
  const id = newId("cnt");
  const me = c.get("user");
  await db.batch([
    db.prepare("INSERT INTO stock_counts (id, status, note, lines, created_by, created_at) VALUES (?, 'open', ?, '[]', ?, ?)").bind(id, body.note || null, me.id, nowIso()),
    auditStmt(db, me.id, "stock_count_start", "pharmacy", id, { note: body.note }),
  ]);
  return c.json({ id }, 201);
});

pharmacyRoutes.get("/stock-counts/:id", manage, async (c) => c.json(await countView(c.env.DB, c.req.param("id"))));

/** Save progress: the full list of counted batches. */
pharmacyRoutes.put("/stock-counts/:id", manage, async (c) => {
  const body = await readJson(c, z.object({ lines: z.array(z.object({ batchId: z.string().max(40), counted: z.number().int().min(0).max(1_000_000) })).max(1500) }));
  const db = c.env.DB;
  const id = c.req.param("id");
  const sc = await db.prepare("SELECT status, lines FROM stock_counts WHERE id = ?").bind(id).first<{ status: string; lines: string }>();
  if (!sc) throw new ApiError(404, "Stock count not found");
  if (sc.status !== "open") throw new ApiError(409, `This count is already ${sc.status}`);
  const old = new Map((JSON.parse(sc.lines) as CountLine[]).map((l) => [l.batchId, l]));
  const want = new Map(body.lines.map((l) => [l.batchId, l.counted]));
  const { results } = want.size
    ? await db.prepare("SELECT id, item_id, qty FROM pharmacy_batches WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify([...want.keys()])).all<{ id: string; item_id: string; qty: number }>()
    : { results: [] };
  if (results.length !== want.size) throw new ApiError(422, "A batch in this count no longer exists. Refresh and try again.");
  const now = new Map(results.map((b) => [b.id, b]));
  const lines: CountLine[] = [...want].map(([batchId, counted]) => {
    const prev = old.get(batchId);
    const b = now.get(batchId)!;
    // The system figure is taken when the batch is counted (or recounted), so sales after that don't show as a shortage.
    return { batchId, itemId: b.item_id, counted, system: prev && prev.counted === counted ? prev.system : b.qty };
  });
  const r = await db.prepare("UPDATE stock_counts SET lines = ? WHERE id = ? AND status = 'open'").bind(JSON.stringify(lines), id).run();
  if (!r.meta.changes) throw new ApiError(409, "This count was just applied or cancelled");
  return c.json(await countView(db, id));
});

/**
 * Apply: each difference becomes a stock adjustment. Same rule as /adjust:
 * pharmacy staff may write off a shortage (with a reason); stock found extra
 * is added only by the admin.
 */
pharmacyRoutes.post("/stock-counts/:id/apply", manage, async (c) => {
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3, "Write the reason").max(200) }));
  const db = c.env.DB;
  const me = c.get("user");
  const v = await countView(db, c.req.param("id"));
  if (v.count.status !== "open") throw new ApiError(409, `This count is already ${v.count.status}`);
  const diffs = v.lines.filter((l) => l.diff !== 0);
  if (diffs.some((l) => l.diff > 0) && !isAdmin(c)) {
    throw new ApiError(403, "Some medicines are more than the system shows. Only the admin can add stock found on counting: ask the admin to apply this count.");
  }
  for (const l of diffs) {
    if (l.current + l.diff < 0) throw new ApiError(409, `${l.name} batch ${l.batch}: only ${l.current} left now (sold meanwhile). Count it again.`);
  }
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare("UPDATE stock_counts SET status = 'applied', applied_by = ?, applied_at = ?, note = CASE WHEN COALESCE(note, '') = '' THEN ? ELSE note || ' · ' || ? END WHERE id = ? AND status = 'open'")
      .bind(me.id, ts, body.reason, body.reason, v.count.id),
    assertChanged(db),
  ];
  for (const l of diffs) {
    stmts.push(
      db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(l.diff, l.batchId),
      db
        .prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(ts, l.itemId, l.batchId, l.diff, l.diff < 0 && l.expiry < currentMonth() ? "expired" : "adjust", v.count.id, `Stock count: ${body.reason}`, me.id),
    );
  }
  stmts.push(auditStmt(db, me.id, "stock_count_apply", "pharmacy", v.count.id, { reason: body.reason, lines: v.lines.length, adjusted: diffs.length, shortValue: v.totals.shortValue, excessValue: v.totals.excessValue }));
  try {
    await db.batch(stmts);
  } catch (err) {
    if (isGuardError(err)) throw new ApiError(409, "This count was just applied or cancelled");
    if (/CHECK constraint/i.test(String(err))) throw new ApiError(409, "Stock changed meanwhile. Please try again.");
    throw err;
  }
  return c.json({ ok: true, adjusted: diffs.length, shortValue: v.totals.shortValue, excessValue: v.totals.excessValue });
});

pharmacyRoutes.post("/stock-counts/:id/cancel", manage, async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const r = await db.prepare("UPDATE stock_counts SET status = 'cancelled' WHERE id = ? AND status = 'open'").bind(id).run();
  if (!r.meta.changes) throw new ApiError(409, "This count is not open");
  await auditStmt(db, c.get("user").id, "stock_count_cancel", "pharmacy", id, {}).run();
  return c.json({ ok: true });
});

// ─── Bills ────────────────────────────────────────────────────────────────

type PhTask = { id: string; status: string; amount: number | null; result_note: string | null };
/** Is a PH number one of the numbers in a task note ("PH/26-27/0001, PH/26-27/0002")? */
const NOTE_HAS = "instr(', ' || result_note || ',', ', ' || ? || ',') > 0";
const isCheckoutNote = (t: PhTask) => t.status === "done" && t.amount != null && /^PH\//.test(t.result_note ?? "");

/**
 * Can medicines go on the visit bill? Only while reception has not billed the
 * visit and its pharmacy task is open, or already carries earlier medicines
 * for the same unpaid bill (a second sale is then added to it).
 */
async function checkoutState(db: D1Database, appointmentId: string): Promise<{ allowed: true; task: PhTask } | { allowed: false; reason: string }> {
  if (await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(appointmentId).first()) {
    return { allowed: false, reason: "Visit already billed — collect at the pharmacy" };
  }
  const task = await db
    .prepare(
      `SELECT id, status, amount, result_note FROM tasks WHERE appointment_id = ? AND kind = 'pharmacy'
       ORDER BY CASE WHEN status IN ('pending','in_progress') THEN 0 WHEN status = 'done' AND amount IS NOT NULL AND result_note LIKE 'PH/%' THEN 1 ELSE 2 END, created_at DESC LIMIT 1`,
    )
    .bind(appointmentId)
    .first<PhTask>();
  if (task && (["pending", "in_progress"].includes(task.status) || isCheckoutNote(task))) return { allowed: true, task };
  return { allowed: false, reason: task ? "Medicines for this visit are already settled — collect at the pharmacy" : "This visit has no pharmacy order — collect at the pharmacy" };
}

async function dayClosed(db: D1Database, date: string) {
  return Boolean(await db.prepare("SELECT 1 FROM day_close WHERE date = ? AND counter = 'pharmacy'").bind(date).first());
}
async function refuseIfClosed(c: Context<AppEnv>, date: string) {
  if (!isAdmin(c) && (await dayClosed(c.env.DB, date))) throw new ApiError(409, "The pharmacy counter is closed for today. Ask the admin.");
}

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
  const task = await db
    .prepare("SELECT id, status FROM tasks WHERE appointment_id = ? AND kind = 'pharmacy' ORDER BY CASE WHEN status IN ('pending','in_progress') THEN 0 ELSE 1 END, created_at DESC LIMIT 1")
    .bind(a.id)
    .first<{ id: string; status: string }>();
  const existing = await db.prepare("SELECT id, number, total, pay_mode FROM pharmacy_sales WHERE appointment_id = ? AND status = 'paid'").bind(a.id).all();
  const chk = await checkoutState(db, a.id);
  return c.json({
    patient: { id: a.patient_id, name: a.patient_name, phone: a.patient_phone, uid: a.patient_uid },
    doctorName: rxs.map((r) => r.doctor_name).join(", ") || a.doctor_name,
    prescriptions: rxs.map((r) => ({ id: r.id, number: r.number, doctorName: r.doctor_name })),
    lines,
    task,
    existing: existing.results,
    // "Add to visit bill" is offered only when the amount will reach reception's bill.
    checkout: chk.allowed ? { allowed: true } : { allowed: false, reason: chk.reason },
  });
});

/**
 * Who is buying: the counter bill's "Patient / customer" box looks up patient
 * records (name or mobile) and earlier counter customers who have no patient
 * record (name + phone from earlier bills). Pharmacy staff don't have
 * patients.view, so this returns only what the bill needs: name, UID, age /
 * gender, mobile, the last visit (date, doctor) and a signed prescription of the
 * last 7 days whose medicines were not billed yet.
 */
pharmacyRoutes.get("/customers", manage, async (c) => {
  const db = c.env.DB;
  const q = (c.req.query("q") ?? "").trim().slice(0, 40);
  const digits = q.replace(/\D/g, "");
  // Mostly digits: a mobile number (4+ digits); else a name (2+ letters).
  const byPhone = digits.length >= 4 && digits.length >= q.replace(/[\s+-]/g, "").length - 1;
  if (!byPhone && q.replace(/[^\p{L}]/gu, "").length < 2) return c.json({ patients: [], customers: [] });
  const term = q.replace(/[%_]/g, "");
  const phoneLike = `%${digits.slice(-10)}%`;
  const starts = `${term}%`;
  const word = `% ${term}%`;
  const LIMIT = 8;
  const { results: pts } = await db
    .prepare(
      `SELECT p.id, p.uid, p.name, p.phone, p.age, p.gender FROM patients p
       WHERE p.archived = 0 AND p.merged_into IS NULL AND ${byPhone ? "p.phone LIKE ?" : "(p.name LIKE ? OR p.name LIKE ? OR p.uid = upper(?))"}
       ORDER BY ${byPhone ? "" : "CASE WHEN p.name LIKE ? THEN 0 ELSE 1 END, "}p.updated_at DESC LIMIT ${LIMIT}`,
    )
    .bind(...(byPhone ? [phoneLike] : [starts, word, term, starts]))
    .all<{ id: string; uid: string; name: string; phone: string; age: number | null; gender: string | null }>();
  const ids = JSON.stringify(pts.map((p) => p.id));
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const [visits, rxs] = pts.length
    ? await Promise.all([
        db
          .prepare(
            `SELECT patient_id, date, doctor_name FROM (
               SELECT a.patient_id, a.date,
                      (SELECT name FROM users WHERE id = COALESCE(a.doctor_id, s.doctor_id, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1))) AS doctor_name,
                      ROW_NUMBER() OVER (PARTITION BY a.patient_id ORDER BY a.date DESC, a.slot_start DESC) AS n
               FROM appointments a JOIN services s ON s.id = a.service_id
               WHERE a.patient_id IN (SELECT value FROM json_each(?)) AND a.status IN ('arrived', 'in_consultation', 'completed')
             ) WHERE n = 1`,
          )
          .bind(ids)
          .all<{ patient_id: string; date: string; doctor_name: string | null }>(),
        // Signed in the last 7 days, and no paid pharmacy bill for that visit or prescription yet.
        db
          .prepare(
            `SELECT r.patient_id, r.id, r.number, r.appointment_id, r.signed_at, u.name AS doctor_name FROM prescriptions r JOIN users u ON u.id = r.doctor_id
             WHERE r.patient_id IN (SELECT value FROM json_each(?)) AND r.status = 'final' AND r.signed_at >= ?
               AND NOT EXISTS (SELECT 1 FROM pharmacy_sales s WHERE s.status = 'paid' AND (s.appointment_id = r.appointment_id OR instr(s.prescription_ids, '"' || r.id || '"') > 0))
             ORDER BY r.signed_at DESC`,
          )
          .bind(ids, since)
          .all<{ patient_id: string; id: string; number: string; appointment_id: string; signed_at: string; doctor_name: string }>(),
      ])
    : [{ results: [] }, { results: [] }];
  const patients = pts.map((p) => {
    const v = visits.results.find((x) => x.patient_id === p.id);
    const rx = rxs.results.find((x) => x.patient_id === p.id);
    return {
      id: p.id,
      uid: p.uid,
      name: p.name,
      phone: p.phone ? p.phone.replace(/^91(?=\d{10}$)/, "") : null,
      age: p.age,
      gender: p.gender,
      lastVisit: v ? { date: v.date, doctorName: v.doctor_name } : null,
      prescription: rx ? { id: rx.id, number: rx.number, appointmentId: rx.appointment_id, doctorName: rx.doctor_name, signedAt: rx.signed_at } : null,
    };
  });
  // Earlier counter bills without a patient record, one line per name + phone.
  const { results: walk } = await db
    .prepare(
      `SELECT MAX(customer_name) AS name, MAX(customer_phone) AS phone, MAX(date) AS last_date, COUNT(*) AS bills FROM pharmacy_sales
       WHERE patient_id IS NULL AND ${byPhone ? "customer_phone LIKE ?" : "(customer_name LIKE ? OR customer_name LIKE ?)"}
       GROUP BY lower(trim(customer_name)), COALESCE(customer_phone, '') ORDER BY last_date DESC LIMIT ${LIMIT}`,
    )
    .bind(...(byPhone ? [phoneLike] : [starts, word]))
    .all<{ name: string; phone: string | null; last_date: string; bills: number }>();
  const known = new Set(patients.map((p) => `${p.name.trim().toLowerCase()}|${p.phone ?? ""}`));
  const customers = walk
    .filter((w) => !known.has(`${w.name.trim().toLowerCase()}|${(w.phone ?? "").replace(/^91(?=\d{10}$)/, "")}`))
    .slice(0, Math.max(0, LIMIT - patients.length))
    .map((w) => ({ name: w.name, phone: w.phone, lastDate: w.last_date, bills: w.bills }));
  return c.json({ patients, customers });
});

const saleSchema = z.object({
  appointmentId: z.string().optional(),
  // The patient record picked in the bill's customer box (counter bill); a visit bill takes the visit's patient.
  patientId: z.string().max(40).optional(),
  taskId: z.string().optional(),
  customerName: z.string().trim().min(2).max(80),
  customerPhone: z.string().trim().max(16).optional(),
  doctorName: z.string().trim().max(160).optional(),
  prescriptionIds: z.array(z.string()).max(10).default([]),
  payMode: z.enum(["checkout", "cash", "upi", "card"]),
  payRef: z.string().trim().max(60).optional(),
  collectId: z.string().max(60).optional(),
  // Made by the bill sheet when it opens: a second tap or a retry returns the same bill.
  clientKey: z.string().trim().min(8).max(64).optional(),
  lines: z
    .array(z.object({ itemId: z.string(), qty: z.number().int().min(1).max(10_000), discountPct: z.number().min(0).max(100).default(0), batchId: z.string().optional() }))
    .min(1)
    .max(60),
});

/** Exact bill total before saving (for showing the amount on a payment QR). Writes nothing. */
pharmacyRoutes.post("/sales/quote", manage, async (c) => {
  const body = await readJson(c, saleSchema);
  const { total } = await priceSale(c.env.DB, body, taxModeOf(await store(c.env.DB)));
  return c.json({ total });
});

async function priceSale(db: D1Database, body: z.infer<typeof saleSchema>, mode: TaxMode) {
  type Out = { item: ItemRow; batch: BatchRow; qty: number; mrpUnit: number; gstRate: number; discountPct: number; tax: ReturnType<typeof lineTax> };
  const out: Out[] = [];
  for (const l of body.lines) {
    const item = await db.prepare("SELECT * FROM pharmacy_items WHERE id = ?").bind(l.itemId).first<ItemRow>();
    if (!item) throw new ApiError(422, "Medicine not found");
    if (item.schedule === "X") throw new ApiError(422, `${item.name} is Schedule X and can't be billed here`);
    const { results: batches } = await db.prepare("SELECT * FROM pharmacy_batches WHERE item_id = ?").bind(item.id).all<BatchRow>();
    const { picks, short, nearExpiryOnly } = allocate(batches, l.qty, l.batchId);
    if (short > 0 && nearExpiryOnly) throw new ApiError(409, `Only near-expiry stock (expires this month) of ${item.name}. Take it off the shelf and give another batch.`);
    if (short > 0) throw new ApiError(409, `Only ${l.qty - short} ${item.unit} of ${item.name} in stock (not expiring this month)`);
    for (const p of picks) {
      const mrpUnit = exactUnitMrp(p.batch.mrp_unit, item.mrp, item.pack_size);
      // A store that doesn't charge GST keeps no rate on the line, so returns and reports stay tax-free too.
      const gstRate = mode === "regular" ? p.batch.gst_rate : 0;
      out.push({ item, batch: p.batch, qty: p.qty, mrpUnit, gstRate, discountPct: l.discountPct, tax: lineTax(mrpUnit, p.qty, l.discountPct, gstRate, mode) });
    }
  }
  const gross = r2(out.reduce((s, o) => s + o.tax.amount, 0));
  return { out, gross, total: Math.round(gross) };
}

async function saleByKey(db: D1Database, key: string) {
  return db.prepare("SELECT id, number, total FROM pharmacy_sales WHERE client_key = ?").bind(key).first<{ id: string; number: string; total: number }>();
}

pharmacyRoutes.post("/sales", manage, async (c) => {
  const body = await readJson(c, saleSchema);
  const db = c.env.DB;
  const me = c.get("user");
  if (body.clientKey) {
    const prev = await saleByKey(db, body.clientKey);
    if (prev) return c.json({ ...prev, repeated: true }, 200);
  }
  const today = istNow().date;
  await refuseIfClosed(c, today);
  let patientId: string | null = null;
  let task: PhTask | null = null;
  if (body.appointmentId) {
    const a = await getAppointment(db, body.appointmentId);
    patientId = a.patient_id;
    if (body.patientId && body.patientId !== a.patient_id) throw new ApiError(422, "This visit belongs to another patient");
  } else if (body.payMode === "checkout") {
    throw new ApiError(422, "A counter sale must be paid at the pharmacy");
  } else if (body.patientId) {
    const p = await db.prepare("SELECT id FROM patients WHERE id = ? AND archived = 0 AND merged_into IS NULL").bind(body.patientId).first<{ id: string }>();
    if (!p) throw new ApiError(422, "Patient record not found. Pick the patient again or type the name.");
    patientId = p.id;
  }
  if (body.payMode === "checkout") {
    const chk = await checkoutState(db, body.appointmentId!);
    if (!chk.allowed) throw new ApiError(409, chk.reason);
    task = chk.task;
  }
  const rules = await billingRules(db);
  const over = body.lines.find((l) => l.discountPct > rules.pharmacyDiscountCapPct);
  if (over && !isAdmin(c)) throw new ApiError(403, `Discount above ${rules.pharmacyDiscountCapPct}% needs the admin`);
  const mode = taxModeOf(await store(db));
  const { out, gross, total } = await priceSale(db, body, mode);
  if (out.some((o) => o.item.schedule === "H1") && !body.prescriptionIds.length && !body.doctorName) {
    throw new ApiError(422, "Schedule H1 medicines need the doctor's name or prescription");
  }
  const sum = (k: "amount" | "taxable" | "cgst" | "sgst") => r2(out.reduce((s, o) => s + o.tax[k], 0));
  const id = newId("sal");
  // The QR payment records which sale used it (UPI / card check report).
  const qr = body.collectId ? await useCollect(db, body.collectId, "pharmacy", null, total, id) : null;
  if (qr && body.payMode !== "upi") throw new ApiError(422, "A QR payment is a UPI payment");
  // A typed UTR / card slip can be used only once across bills, QRs and sales.
  if (!qr && body.payRef) {
    const used = await refUsed(db, body.payRef);
    if (used) throw new ApiError(409, `This reference is already used on ${used}`);
  }
  const mrpValue = r2(out.reduce((s, o) => s + o.mrpUnit * o.qty, 0));
  const discount = r2(mrpValue - gross);
  // Every check has passed: only now take the bill number.
  const number = await nextNumber(db, "PH");
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO pharmacy_sales (id, number, date, appointment_id, patient_id, customer_name, customer_phone, doctor_name, prescription_ids, taxable, cgst, sgst, discount, round_off, total, pay_mode, pay_ref, share_token, created_by, created_at, client_key, tax_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, number, today, body.appointmentId ?? null, patientId, body.customerName, body.customerPhone ?? null, body.doctorName ?? null, JSON.stringify(body.prescriptionIds), sum("taxable"), sum("cgst"), sum("sgst"), discount, r2(total - gross), total, body.payMode, qr?.ref ?? body.payRef ?? null, randomToken(18), me.id, ts, body.clientKey ?? null, mode),
    // The same QR payment can't pay two bills, even when both are saved at once.
    ...(qr ? [qr.stmt, assertChanged(db)] : []),
  ];
  for (const o of out) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO pharmacy_sale_lines (id, sale_id, item_id, batch_id, name, hsn, batch, expiry, schedule, qty, mrp_unit, discount_pct, gst_rate, taxable, cgst, sgst, amount)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(newId("sl"), id, o.item.id, o.batch.id, [o.item.name, o.item.strength].filter(Boolean).join(" "), o.item.hsn, o.batch.batch, o.batch.expiry, o.item.schedule, o.qty, o.mrpUnit, o.discountPct, o.gstRate, o.tax.taxable, o.tax.cgst, o.tax.sgst, o.tax.amount),
      // CHECK (qty >= 0) makes the whole bill fail if someone else sold the last strip meanwhile.
      db.prepare("UPDATE pharmacy_batches SET qty = qty - ? WHERE id = ?").bind(o.qty, o.batch.id),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'sale', ?, ?, ?)").bind(ts, o.item.id, o.batch.id, -o.qty, id, number, me.id),
    );
  }
  if (task) {
    // Onto the visit bill. A second medicines bill for the same unpaid visit is added, not overwritten.
    // The guard fails the whole sale if reception billed the visit meanwhile.
    stmts.push(
      db
        .prepare(
          `UPDATE tasks SET
             amount = CASE WHEN status = 'done' THEN COALESCE(amount, 0) ELSE 0 END + ?,
             result_note = CASE WHEN status = 'done' AND result_note LIKE 'PH/%' THEN result_note || ', ' || ? ELSE ? END,
             status = 'done', done_at = ?, done_by = ?, assigned_to = COALESCE(assigned_to, ?), updated_at = ?
           WHERE id = ? AND kind = 'pharmacy'
             AND (status IN ('pending','in_progress') OR (status = 'done' AND amount IS NOT NULL AND result_note LIKE 'PH/%'))
             AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.appointment_id = tasks.appointment_id AND b.cancelled = 0)`,
        )
        .bind(total, number, number, ts, me.id, me.id, ts, task.id),
      assertChanged(db),
    );
  } else if (body.taskId) {
    // Paid here: the visit's pharmacy task is marked done with the bill number.
    stmts.push(
      db
        .prepare("UPDATE tasks SET status = 'done', amount = NULL, result_note = ?, done_at = ?, done_by = ?, assigned_to = COALESCE(assigned_to, ?), updated_at = ? WHERE id = ? AND kind = 'pharmacy' AND status IN ('pending','in_progress')")
        .bind(`${number} · ₹${total} paid at pharmacy (${body.payMode})`, ts, me.id, me.id, ts, body.taskId),
    );
  }
  stmts.push(auditStmt(db, me.id, "sale", "pharmacy", id, { number, total, payMode: body.payMode, taxMode: mode, discount, discountBy: discount > 0 ? me.name : undefined, maxDiscountPct: Math.max(...body.lines.map((l) => l.discountPct)) }));
  try {
    await batchWithNumber(db, stmts, "PH", number);
  } catch (err) {
    if (body.clientKey && /UNIQUE/i.test(String(err))) {
      const prev = await saleByKey(db, body.clientKey);
      if (prev) return c.json({ ...prev, repeated: true }, 200);
    }
    if (isGuardError(err)) throw new ApiError(409, task ? "Visit already billed — collect at the pharmacy" : "This QR payment is already used");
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
pharmacyRoutes.get("/sales/:id", manage, async (c) => {
  const data = await loadSale(c.env.DB, c.req.param("id"));
  const rules = await billingRules(c.env.DB);
  const age = daysBetween(data.sale.date, istNow().date);
  return c.json({ ...data, returnWindow: { days: rules.returnDays, age, open: age <= rules.returnDays } });
});

pharmacyRoutes.get("/sales/:id/share", manage, async (c) => {
  const { sale } = await loadSale(c.env.DB, c.req.param("id"));
  // Sharing again renews the patient's link (it works for 180 days from the last share).
  await c.env.DB.prepare("UPDATE pharmacy_sales SET shared_at = ? WHERE id = ?").bind(nowIso(), sale.id).run();
  const url = `${c.env.PUBLIC_SITE_URL}/bill?id=${sale.id}&t=${sale.share_token}`;
  const text = `नमस्ते ${String(sale.customer_name).split(" ")[0]}, दक्ष मेडिकल स्टोर (DSP Neuro Center) का बिल ${sale.number}: ₹${sale.total}\n${url}`;
  const phone = String(sale.customer_phone ?? "").replace(/\D/g, "");
  const to = phone.length === 10 ? `91${phone}` : phone;
  return c.json({ url, text, waUrl: `https://wa.me/${to}?text=${encodeURIComponent(text)}` });
});

/** The visit's pharmacy task that carries this bill number. */
async function taskForSale(db: D1Database, appointmentId: string, number: string) {
  return db
    .prepare(`SELECT id, status, amount, result_note FROM tasks WHERE appointment_id = ? AND kind = 'pharmacy' AND status = 'done' AND (${NOTE_HAS} OR result_note LIKE ?)`)
    .bind(appointmentId, number, `${number} ·%`)
    .first<PhTask>();
}

pharmacyRoutes.post("/sales/:id/cancel", manage, async (c) => {
  const body = await readJson(c, z.object({ reason: z.string().trim().min(3, "Write the reason").max(200) }));
  const db = c.env.DB;
  const me = c.get("user");
  const { sale, lines } = await loadSale(db, c.req.param("id"));
  if (sale.status !== "paid") throw new ApiError(409, "Already cancelled");
  if (sale.date !== istNow().date && !isAdmin(c)) throw new ApiError(403, "Only the admin can cancel an older bill. Use a return instead.");
  await refuseIfClosed(c, istNow().date);
  if (sale.returned > 0) throw new ApiError(409, "This bill has returns. Return the rest instead of cancelling.");
  if (sale.appointment_id && sale.pay_mode === "checkout" && (await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(sale.appointment_id).first())) {
    throw new ApiError(409, "The visit bill already includes these medicines. Cancel that bill first, or make a return.");
  }
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [
    // First, so a second tap fails here before any stock goes back twice.
    db.prepare("UPDATE pharmacy_sales SET status = 'cancelled', cancelled_reason = ?, cancelled_at = ? WHERE id = ? AND status = 'paid' AND returned = 0").bind(body.reason, ts, sale.id),
    assertChanged(db),
    ...lines.flatMap((l) => [
      db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(l.qty, l.batch_id),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'cancel', ?, ?, ?)").bind(ts, l.item_id, l.batch_id, l.qty, sale.id, sale.number, me.id),
    ]),
  ];
  // The visit goes back to the pharmacy so medicines can be billed again,
  // or keeps the other medicines bill still on its unpaid charge.
  if (sale.appointment_id) {
    const t = await taskForSale(db, sale.appointment_id, sale.number);
    if (t) {
      const rest = sale.pay_mode === "checkout" ? (t.result_note ?? "").split(", ").filter((n) => n && n !== sale.number) : [];
      stmts.push(
        rest.length
          ? db.prepare("UPDATE tasks SET amount = MAX(0, COALESCE(amount, 0) - ?), result_note = ?, updated_at = ? WHERE id = ?").bind(sale.total, rest.join(", "), ts, t.id)
          : db.prepare("UPDATE tasks SET status = 'pending', amount = NULL, result_note = NULL, done_at = NULL, updated_at = ? WHERE id = ?").bind(ts, t.id),
      );
    }
  }
  stmts.push(auditStmt(db, me.id, "sale_cancel", "pharmacy", sale.id, { ...body, number: sale.number, total: sale.total, payMode: sale.pay_mode, payRef: sale.pay_ref }));
  try {
    await db.batch(stmts);
  } catch (err) {
    if (isGuardError(err)) throw new ApiError(409, "Already cancelled");
    throw err;
  }
  // Money already received has to go back to the patient.
  const qr = /QR/.test(String(sale.pay_ref ?? ""));
  const message =
    sale.pay_mode === "checkout"
      ? null
      : qr && /Razorpay/.test(String(sale.pay_ref))
        ? `Paid by Razorpay QR: refund ₹${sale.total} from the payment (Payments → Refund).`
        : qr
          ? `Paid by UPI QR: send ₹${sale.total} back to the patient by UPI.`
          : `Give back ₹${sale.total} (${String(sale.pay_mode).toUpperCase()}).`;
  return c.json({ ok: true, refundNeeded: Boolean(message), refundQr: qr, message });
});

const RETURN_MODES = ["cash", "upi", "card", "original"] as const;

/** Return some medicines: a credit note, stock back (or written off), and the visit charge reduced if not billed yet. */
pharmacyRoutes.post("/sales/:id/return", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      lines: z.array(z.object({ lineId: z.string(), qty: z.number().int().min(1).max(10_000) })).min(1).max(60),
      reason: z.string().trim().min(3, "Write the reason for the return").max(200),
      // How the money goes back: cash, UPI, card, or the way it was paid (QR / Razorpay refund).
      refundMode: z.enum(RETURN_MODES).default("cash"),
      // Off for opened or damaged packs: they don't go back into sellable stock.
      restock: z.boolean().default(true),
    }),
  );
  const db = c.env.DB;
  const me = c.get("user");
  const { sale, lines } = await loadSale(db, c.req.param("id"));
  if (sale.status !== "paid") throw new ApiError(409, "This bill is cancelled");
  const today = istNow().date;
  const rules = await billingRules(db);
  const age = daysBetween(sale.date, today);
  const late = age > rules.returnDays;
  if (late && !isAdmin(c)) throw new ApiError(403, `Returns are taken within ${rules.returnDays} days of the bill (this one is ${age} days old). Ask the admin.`);
  await refuseIfClosed(c, today);
  // The same line twice in one request is added up before checking.
  const want = new Map<string, number>();
  for (const r of body.lines) want.set(r.lineId, (want.get(r.lineId) ?? 0) + r.qty);
  const out: { line: any; qty: number; tax: ReturnType<typeof lineTax> }[] = [];
  for (const [lineId, q] of want) {
    const line = lines.find((l) => l.id === lineId);
    if (!line) throw new ApiError(422, "Line not on this bill");
    if (q > line.qty - line.returned_qty) throw new ApiError(422, `Only ${line.qty - line.returned_qty} of ${line.name} can be returned`);
    out.push({ line, qty: q, tax: lineTax(line.mrp_unit, q, line.discount_pct, line.gst_rate, (sale.tax_mode ?? "regular") as TaxMode) });
  }
  const total = r2(out.reduce((s, o) => s + o.tax.amount, 0));
  let refund: string = body.refundMode;
  if (sale.appointment_id && sale.pay_mode === "checkout" && !(await db.prepare("SELECT 1 FROM bills WHERE appointment_id = ? AND cancelled = 0").bind(sale.appointment_id).first())) {
    // Not paid yet: lower what the patient pays at checkout instead of handing back money.
    refund = "bill";
  }
  const id = newId("ret");
  const number = await nextNumber(db, "CN");
  const ts = nowIso();
  const stmts: D1PreparedStatement[] = [
    db.prepare("UPDATE pharmacy_sales SET returned = returned + ? WHERE id = ? AND status = 'paid'").bind(total, sale.id),
    assertChanged(db),
    db
      .prepare("INSERT INTO pharmacy_returns (id, number, sale_id, lines, total, reason, created_by, created_at, date, refund_mode, restock) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, number, sale.id, JSON.stringify(out.map((o) => ({ lineId: o.line.id, name: o.line.name, batch: o.line.batch, hsn: o.line.hsn, gstRate: o.line.gst_rate, qty: o.qty, ...o.tax }))), total, body.reason, me.id, ts, today, refund, body.restock ? 1 : 0),
  ];
  for (const o of out) {
    stmts.push(
      // Two returns at once can't together take back more than was sold.
      db.prepare("UPDATE pharmacy_sale_lines SET returned_qty = returned_qty + ? WHERE id = ? AND returned_qty + ? <= qty").bind(o.qty, o.line.id, o.qty),
      assertChanged(db),
      db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'return', ?, ?, ?)").bind(ts, o.line.item_id, o.line.batch_id, o.qty, id, number, me.id),
    );
    if (body.restock) stmts.push(db.prepare("UPDATE pharmacy_batches SET qty = qty + ? WHERE id = ?").bind(o.qty, o.line.batch_id));
    // Opened or damaged: the return is recorded and written off at once; the shelf stock doesn't change.
    else stmts.push(db.prepare("INSERT INTO pharmacy_moves (at, item_id, batch_id, qty, kind, ref_id, note, user_id) VALUES (?, ?, ?, ?, 'writeoff', ?, ?, ?)").bind(ts, o.line.item_id, o.line.batch_id, -o.qty, id, `${number}: not resaleable · ${body.reason}`, me.id));
  }
  if (refund === "bill") {
    stmts.push(db.prepare(`UPDATE tasks SET amount = MAX(0, amount - ?), updated_at = ? WHERE appointment_id = ? AND kind = 'pharmacy' AND status = 'done' AND ${NOTE_HAS}`).bind(Math.round(total), ts, sale.appointment_id, sale.number));
  }
  stmts.push(auditStmt(db, me.id, "sale_return", "pharmacy", id, { sale: sale.number, number, total, refund, restock: body.restock, lateOverride: late || undefined }));
  try {
    await batchWithNumber(db, stmts, "CN", number);
  } catch (err) {
    if (isGuardError(err)) throw new ApiError(409, "These medicines were already returned, or the bill changed. Refresh and check.");
    throw err;
  }
  return c.json({ id, number, total, refund, restock: body.restock }, 201);
});

// ─── Day close (cash at the pharmacy counter) ─────────────────────────────

async function dayTotals(db: D1Database, date: string) {
  const [{ results: modes }, { results: refunds }, cancelled] = await Promise.all([
    db.prepare("SELECT pay_mode, COUNT(*) AS bills, SUM(total) AS total FROM pharmacy_sales WHERE status = 'paid' AND date = ? GROUP BY pay_mode").bind(date).all<{ pay_mode: string; bills: number; total: number }>(),
    db.prepare("SELECT refund_mode, COUNT(*) AS notes, ROUND(SUM(total), 2) AS total FROM pharmacy_returns WHERE date = ? GROUP BY refund_mode").bind(date).all<{ refund_mode: string; notes: number; total: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM pharmacy_sales WHERE status = 'cancelled' AND date = ?").bind(date).first<{ n: number }>(),
  ]);
  const sales: Record<string, number> = Object.fromEntries(modes.map((m) => [m.pay_mode, m.total]));
  const back: Record<string, number> = Object.fromEntries(refunds.map((r) => [r.refund_mode, r.total]));
  return { sales, bills: modes.reduce((s, m) => s + m.bills, 0), refunds: back, cancelled: cancelled?.n ?? 0, cashSales: sales.cash ?? 0, cashRefunds: r2(back.cash ?? 0) };
}

pharmacyRoutes.get("/day-close", manage, async (c) => {
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "Date must be YYYY-MM-DD");
  const db = c.env.DB;
  const row = await db.prepare("SELECT d.*, u.name AS closed_name FROM day_close d LEFT JOIN users u ON u.id = d.closed_by WHERE d.date = ? AND d.counter = 'pharmacy'").bind(date).first<any>();
  return c.json({ date, closed: row ? { ...row, totals: JSON.parse(row.totals) } : null, preview: await dayTotals(db, date) });
});

pharmacyRoutes.post("/day-close", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      date: z.string().refine(isDate).optional(),
      openingCash: z.number().int().min(0).max(10_000_000).default(0),
      countedCash: z.number().min(0).max(10_000_000),
      note: z.string().trim().max(300).optional(),
    }),
  );
  const db = c.env.DB;
  const me = c.get("user");
  const date = body.date ?? istNow().date;
  if (date > istNow().date) throw new ApiError(422, "Can't close a day that hasn't come yet");
  const t = await dayTotals(db, date);
  // Cash expected in the drawer: the float it started with, plus cash bills, less cash handed back on returns.
  const expected = r2(body.openingCash + t.cashSales - t.cashRefunds);
  const variance = r2(body.countedCash - expected);
  try {
    await db.batch([
      db
        .prepare("INSERT INTO day_close (date, counter, opening_cash, expected_cash, counted_cash, variance, totals, note, closed_by, closed_at) VALUES (?, 'pharmacy', ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(date, body.openingCash, expected, body.countedCash, variance, JSON.stringify(t), body.note ?? null, me.id, nowIso()),
      auditStmt(db, me.id, "day_close", "pharmacy", date, { expected, counted: body.countedCash, variance }),
    ]);
  } catch (err) {
    if (/UNIQUE|PRIMARY KEY/i.test(String(err))) throw new ApiError(409, "This day is already closed");
    throw err;
  }
  return c.json({ date, expectedCash: expected, countedCash: body.countedCash, variance, totals: t }, 201);
});

/** Open a closed day again (admin only) so the counter can bill that day; close it again when done. */
pharmacyRoutes.delete("/day-close", manage, async (c) => {
  if (!isAdmin(c)) throw new ApiError(403, "Only the admin can reopen a closed day");
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "Date must be YYYY-MM-DD");
  const db = c.env.DB;
  const me = c.get("user");
  const row = await db.prepare("SELECT closed_by, closed_at, variance FROM day_close WHERE date = ? AND counter = 'pharmacy'").bind(date).first<{ closed_by: string | null; closed_at: string; variance: number }>();
  if (!row) throw new ApiError(404, "This day is not closed");
  await db.batch([
    db.prepare("DELETE FROM day_close WHERE date = ? AND counter = 'pharmacy'").bind(date),
    auditStmt(db, me.id, "day_reopen", "pharmacy", date, { closedAt: row.closed_at, variance: row.variance }),
  ]);
  return c.json({ ok: true, date });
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
  // thisMonth: still in date but no longer sold (the counter gives the next batch).
  return c.json({ batches: results.map((b) => ({ ...b, expired: b.expiry < currentMonth(), thisMonth: b.expiry === currentMonth() })), days });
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
    // Returns by the IST day of the credit note.
    db.prepare(`SELECT COALESCE(SUM(r.total), 0) AS total FROM pharmacy_returns r WHERE COALESCE(r.date, ${IST_DATE("r.created_at")}) BETWEEN ? AND ?`).bind(from, to).first<{ total: number }>(),
  ]);
  const gross = (days as { total: number }[]).reduce((s, d) => s + d.total, 0);
  return c.json({ from, to, days, modes, top, totals: { gross, returns: r2(ret?.total ?? 0), net: r2(gross - (ret?.total ?? 0)) } });
});

type GstRow = { hsn: string; gst_rate: number; qty: number; taxable: number; cgst: number; sgst: number; amount: number; cnQty: number; cnTaxable: number; cnCgst: number; cnSgst: number; cnAmount: number; netTaxable: number; netCgst: number; netSgst: number; netAmount: number };

/**
 * HSN- and rate-wise sales less credit notes. Keys are the union of both, so
 * a credit note for an HSN with no sales in the period still shows (negative).
 */
async function gstRows(db: D1Database, from: string, to: string) {
  const { results: sales } = await db
    .prepare(
      `SELECT l.hsn, l.gst_rate, SUM(l.qty) AS qty, ROUND(SUM(l.taxable), 2) AS taxable, ROUND(SUM(l.cgst), 2) AS cgst, ROUND(SUM(l.sgst), 2) AS sgst, ROUND(SUM(l.amount), 2) AS amount
       FROM pharmacy_sale_lines l JOIN pharmacy_sales s ON s.id = l.sale_id WHERE s.status = 'paid' AND s.date BETWEEN ? AND ? GROUP BY l.hsn, l.gst_rate`,
    )
    .bind(from, to)
    .all<{ hsn: string; gst_rate: number; qty: number; taxable: number; cgst: number; sgst: number; amount: number }>();
  const { results: rets } = await db.prepare(`SELECT lines FROM pharmacy_returns WHERE COALESCE(date, ${IST_DATE("created_at")}) BETWEEN ? AND ?`).bind(from, to).all<{ lines: string }>();
  const map = new Map<string, GstRow>();
  const row = (hsn: string, rate: number) => {
    const k = `${hsn}|${rate}`;
    let r = map.get(k);
    if (!r) map.set(k, (r = { hsn, gst_rate: rate, qty: 0, taxable: 0, cgst: 0, sgst: 0, amount: 0, cnQty: 0, cnTaxable: 0, cnCgst: 0, cnSgst: 0, cnAmount: 0, netTaxable: 0, netCgst: 0, netSgst: 0, netAmount: 0 }));
    return r;
  };
  for (const s of sales) Object.assign(row(s.hsn, s.gst_rate), { qty: s.qty, taxable: s.taxable, cgst: s.cgst, sgst: s.sgst, amount: s.amount });
  for (const r of rets) {
    for (const l of JSON.parse(r.lines) as { hsn: string; gstRate: number; qty: number; taxable: number; cgst: number; sgst: number; amount: number }[]) {
      const x = row(l.hsn, l.gstRate);
      x.cnQty += l.qty;
      x.cnTaxable = r2(x.cnTaxable + l.taxable);
      x.cnCgst = r2(x.cnCgst + l.cgst);
      x.cnSgst = r2(x.cnSgst + l.sgst);
      x.cnAmount = r2(x.cnAmount + l.amount);
    }
  }
  return [...map.values()]
    .map((x) => ({ ...x, netTaxable: r2(x.taxable - x.cnTaxable), netCgst: r2(x.cgst - x.cnCgst), netSgst: r2(x.sgst - x.cnSgst), netAmount: r2(x.amount - x.cnAmount) }))
    .sort((a, b) => a.hsn.localeCompare(b.hsn) || a.gst_rate - b.gst_rate);
}

/** GST summary for the CA: HSN-wise and rate-wise, sales less credit notes. */
pharmacyRoutes.get("/reports/gst", manage, async (c) => {
  const db = c.env.DB;
  const { from, to } = range(c);
  const rows = await gstRows(db, from, to);
  const tot = (k: "netTaxable" | "netCgst" | "netSgst") => r2(rows.reduce((s, r) => s + r[k], 0));
  const { results: purchases } = await db.prepare("SELECT ROUND(SUM(taxable), 2) AS taxable, ROUND(SUM(gst), 2) AS gst FROM pharmacy_purchases WHERE status = 'active' AND invoice_date BETWEEN ? AND ?").bind(from, to).all();
  const st = await store(db);
  return c.json({ from, to, rows, totals: { taxable: tot("netTaxable"), cgst: tot("netCgst"), sgst: tot("netSgst") }, purchases: purchases[0] ?? { taxable: 0, gst: 0 }, store: st, taxMode: taxModeOf(st) });
});

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  if (/^-?\d+(\.\d+)?$/.test(s)) return s;
  // Quote text, and stop a spreadsheet from reading a value as a formula.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n']/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\n");

/**
 * GSTR-1 style figures for the period: B2C (small) rate-wise, HSN summary and
 * the document summary (PH bills, CN credit notes, DN debit notes, counting
 * cancelled bills and unused numbers). `csv` is ready to save for the CA.
 */
pharmacyRoutes.get("/reports/gstr1", manage, async (c) => {
  const db = c.env.DB;
  const { from, to } = range(c);
  const st = await store(db);
  const rows = await gstRows(db, from, to);
  const pos = `${st.stateCode || "05"}-${st.stateName || "Uttarakhand"}`;
  const rates = new Map<number, { taxable: number; cgst: number; sgst: number }>();
  for (const r of rows) {
    const x = rates.get(r.gst_rate) ?? { taxable: 0, cgst: 0, sgst: 0 };
    rates.set(r.gst_rate, { taxable: r2(x.taxable + r.netTaxable), cgst: r2(x.cgst + r.netCgst), sgst: r2(x.sgst + r.netSgst) });
  }
  const b2cs = [...rates.entries()].sort((a, b) => a[0] - b[0]).map(([rate, v]) => ({ type: "OE", pos, rate, ...v }));
  const hsn = rows.map((r) => ({ hsn: r.hsn, uqc: "NOS", qty: r.qty - r.cnQty, value: r.netAmount, rate: r.gst_rate, taxable: r.netTaxable, cgst: r.netCgst, sgst: r.netSgst }));

  const series = async (name: "PH" | "CN" | "DN", sql: string) => {
    const { results } = await db.prepare(sql).bind(from, to).all<{ number: string; cancelled: number }>();
    const { results: voids } = await db.prepare(`SELECT number FROM number_voids WHERE series = ? AND ${IST_DATE("created_at")} BETWEEN ? AND ?`).bind(name, from, to).all<{ number: string }>();
    const all = [...results.map((r) => r.number), ...voids.map((v) => v.number)].sort();
    return { series: name, from: all[0] ?? "", to: all.at(-1) ?? "", total: all.length, cancelled: results.filter((r) => r.cancelled).length + voids.length, unused: voids.map((v) => v.number) };
  };
  const docs = [
    { nature: "Invoices for outward supply", ...(await series("PH", "SELECT number, status = 'cancelled' AS cancelled FROM pharmacy_sales WHERE date BETWEEN ? AND ?")) },
    { nature: "Credit Note", ...(await series("CN", `SELECT number, 0 AS cancelled FROM pharmacy_returns WHERE COALESCE(date, ${IST_DATE("created_at")}) BETWEEN ? AND ?`)) },
    { nature: "Debit Note", ...(await series("DN", "SELECT number, 0 AS cancelled FROM pharmacy_purchase_returns WHERE date BETWEEN ? AND ?")) },
  ];
  const csv = toCsv([
    [st.storeName, st.gstin ? `GSTIN ${st.gstin}` : "GSTIN not set", `${from} to ${to}`],
    [],
    ["B2CS (rate-wise)"],
    ["Type", "Place Of Supply", "Rate", "Taxable Value", "Central Tax", "State/UT Tax", "Cess Amount"],
    ...b2cs.map((b) => [b.type, b.pos, b.rate, b.taxable.toFixed(2), b.cgst.toFixed(2), b.sgst.toFixed(2), "0.00"]),
    [],
    ["HSN summary"],
    ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax", "Central Tax", "State/UT Tax", "Cess"],
    ...hsn.map((h) => [h.hsn, "Medicines", h.uqc, h.qty, h.value.toFixed(2), h.rate, h.taxable.toFixed(2), "0.00", h.cgst.toFixed(2), h.sgst.toFixed(2), "0.00"]),
    [],
    ["Documents issued"],
    ["Nature of Document", "Sr. No. From", "Sr. No. To", "Total Number", "Cancelled"],
    ...docs.map((d) => [d.nature, d.from, d.to, d.total, d.cancelled]),
  ]);
  return c.json({ from, to, b2cs, hsn, docs, csv, taxMode: taxModeOf(st) });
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
  const row = await db
    .prepare("SELECT s.share_token, s.created_at, s.shared_at, COALESCE(p.phone, s.customer_phone) AS phone FROM pharmacy_sales s LEFT JOIN patients p ON p.id = s.patient_id WHERE s.id = ?")
    .bind(c.req.param("id"))
    .first<{ share_token: string; created_at: string; shared_at: string | null; phone: string | null }>();
  const enc = new TextEncoder();
  if (!row || !timingSafeEqual(enc.encode(row.share_token), enc.encode(c.req.query("t") ?? ""))) throw new ApiError(404, "Bill not found");
  // Links work for 180 days from the bill or the last share; My bookings (same mobile) still opens older ones.
  if (await shareLinkExpired(c, [row.created_at, row.shared_at], row.phone)) return expiredLink(c);
  const data = await loadSale(db, c.req.param("id"));
  c.header("Cache-Control", "no-store");
  // Anyone holding the link sees the bill: leave out the phone, record links and staff names.
  const { customer_phone: _phone, patient_id: _p, appointment_id: _a, prescription_ids: _rx, created_by: _by, created_name: _name, share_token: _t, client_key: _k, ...sale } = data.sale;
  return c.json({
    sale,
    lines: data.lines,
    returns: data.returns.map((r) => ({ number: r.number, total: r.total, created_at: r.created_at, date: r.date, reason: r.reason })),
    store: data.store,
  });
});
