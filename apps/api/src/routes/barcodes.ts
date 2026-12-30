/**
 * Barcodes for Daksh Medical Store, Marg-style.
 *
 * - Own stickers (QR by default, Code 128 as the other style): /labels gives
 *   what to print for a purchase, a list of batches (GET) or a list of medicines
 *   (POST, the bulk print). Every label has a STRIP code and a BOX code DK0000001…
 *   (services/owncodes.ts: made once, kept for ever). A batch label carries the
 *   batch's own codes, so scanning it sells exactly that batch (MRP, expiry); a
 *   medicine label (no batch) carries the medicine's codes.
 * - Phone as scanner: the counter computer opens a pairing (QR + 6-digit code),
 *   a phone logged into the portal sends each scan to /relay/:id, and the
 *   computer polls /relay/:id?after=<seq>. Pairings last 12 h; the daily
 *   retention job (lib/auth.ts sweepRetention) removes expired ones.
 *
 * Pair ids are "<6-digit short code>-<20 random chars>". The short code is what
 * staff type on the phone; it is unique among live pairs. Joining still needs a
 * login with pharmacy rights (or the same user), so 6 digits are enough.
 */
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { numericCode, randomToken } from "../lib/crypto";
import { hitRateLimit, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { ensureOwnCodes, ownKey } from "../services/owncodes";
import { currentMonth, r2 } from "../services/pharmacy";

export const barcodeRoutes = new Hono<AppEnv>();
const manage = requirePermission("pharmacy.manage");

const PAIR_HOURS = 12;
/** Codes older than this are dropped from a pairing when the phone sends a new one. */
const RELAY_KEEP_MS = 30 * 60_000;
const MAX_LABEL_BATCHES = 200;
const MAX_LABEL_ITEMS = 500;
const MAX_COPIES = 200;

/** One label line: a batch (batch_id set) or a medicine without batch. */
type LabelRow = {
  batch_id: string | null;
  item_id: string;
  name: string;
  strength: string;
  form: string;
  pack_size: number;
  unit: string;
  box_strips: number;
  item_mrp: number | null;
  batch: string | null;
  expiry: string | null;
  mrp_unit: number | null;
  /** Units: the batch's stock, or the medicine's stock for a medicine label. */
  qty: number;
  /** Packs bought on the purchase (with free packs), purchase labels only. */
  packs: number | null;
  mrp_pack: number | null;
};

const ITEM_COLS = `i.name, i.strength, i.form, i.pack_size, i.unit, i.box_strips, i.mrp AS item_mrp`;
const LABEL_COLS = `b.id AS batch_id, b.item_id, ${ITEM_COLS}, b.batch, b.expiry, b.mrp_unit, b.qty`;
/** In-date stock of a medicine, in units. */
const STOCK = `(SELECT COALESCE(SUM(qty), 0) FROM pharmacy_batches x WHERE x.item_id = i.id AND x.qty > 0 AND x.expiry >= ?)`;
const clampCopies = (n: number) => Math.min(MAX_COPIES, Math.max(0, Math.floor(n)));

/** Labels with codes (made now when missing), MRPs and suggested copies. */
async function buildLabels(c: Context<AppEnv>, rows: LabelRow[]) {
  const db = c.env.DB;
  const codes = await ensureOwnCodes(
    db,
    rows.map((r) => ({ itemId: r.item_id, batchId: r.batch_id })),
    c.get("user").id,
  );
  const itemIds = [...new Set(rows.map((r) => r.item_id))];
  const mfr = itemIds.length
    ? (
        await db
          .prepare("SELECT code, item_id, pack_units FROM pharmacy_barcodes WHERE source = 'mfr' AND item_id IN (SELECT value FROM json_each(?)) ORDER BY created_at")
          .bind(JSON.stringify(itemIds))
          .all<{ code: string; item_id: string; pack_units: number }>()
      ).results
    : [];
  const st = await db.prepare("SELECT value FROM settings WHERE key = 'pharmacy'").first<{ value: string }>();
  const storeName = (JSON.parse(st?.value ?? "{}") as { storeName?: string }).storeName || "Daksh Medical Store";

  const labels = rows.flatMap((r) => {
    const own = codes.get(ownKey(r.item_id, r.batch_id));
    if (!own) return [];
    const pack = Math.max(1, r.pack_size || 1);
    const boxOf = Math.max(1, r.box_strips || 1);
    // Pack MRP: what the purchase said, else the batch's unit MRP × pack, else the medicine's MRP.
    const mrpPack = r.mrp_pack ?? (r.mrp_unit != null ? r.mrp_unit * pack : r.item_mrp);
    const stripsHeld = r.packs != null ? Math.ceil(r.packs) : Math.ceil(Math.max(0, r.qty) / pack);
    // Nothing in stock (a new medicine): one strip label and one box label to start with.
    const strips = stripsHeld > 0 ? clampCopies(stripsHeld) : 1;
    const boxes = stripsHeld > 0 ? clampCopies(stripsHeld / boxOf) : 1;
    return [
      {
        key: ownKey(r.item_id, r.batch_id),
        /** The strip code (kept as `code` for older screens). */
        code: own.strip,
        stripCode: own.strip,
        boxCode: own.box,
        batchId: r.batch_id,
        itemId: r.item_id,
        name: r.name,
        strength: r.strength,
        form: r.form,
        packSize: pack,
        unit: r.unit,
        boxStrips: boxOf,
        batch: r.batch,
        expiry: r.expiry,
        mrpPack: mrpPack != null ? r2(mrpPack) : null,
        mrpUnit: mrpPack != null ? r2(mrpPack / pack) : null,
        mrpBox: mrpPack != null ? r2(mrpPack * boxOf) : null,
        stock: r.qty,
        suggestedCopies: Math.max(1, strips),
        suggestedStrips: strips,
        suggestedBoxes: boxes,
        mfrCodes: mfr.filter((m) => m.item_id === r.item_id).map((m) => ({ code: m.code, packUnits: m.pack_units })),
      },
    ];
  });
  return { store: { name: storeName }, labels };
}

/** Medicines in the order asked: one label each (mode item), or one per batch in stock (mode batch). */
async function itemRows(db: D1Database, ids: string[], mode: "item" | "batch") {
  const m = currentMonth();
  const { results: items } = await db
    .prepare(`SELECT NULL AS batch_id, i.id AS item_id, ${ITEM_COLS}, NULL AS batch, NULL AS expiry, NULL AS mrp_unit, ${STOCK} AS qty, NULL AS packs, NULL AS mrp_pack FROM pharmacy_items i WHERE i.id IN (SELECT value FROM json_each(?))`)
    .bind(m, JSON.stringify(ids))
    .all<LabelRow>();
  const byItem = new Map(items.map((r) => [r.item_id, r]));
  const batches = new Map<string, LabelRow[]>();
  if (mode === "batch") {
    const { results } = await db
      .prepare(
        `SELECT ${LABEL_COLS}, NULL AS packs, NULL AS mrp_pack FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id
         WHERE b.item_id IN (SELECT value FROM json_each(?)) AND b.qty > 0 AND b.expiry >= ? ORDER BY b.expiry, b.created_at`,
      )
      .bind(JSON.stringify(ids), m)
      .all<LabelRow>();
    for (const b of results) batches.set(b.item_id, [...(batches.get(b.item_id) ?? []), b]);
  }
  return [...new Set(ids)].flatMap((id) => {
    const it = byItem.get(id);
    if (!it) return [];
    // No batch in stock: a medicine label (no Exp / batch) instead.
    return batches.get(id) ?? [it];
  });
}

barcodeRoutes.get("/labels", manage, async (c) => {
  const db = c.env.DB;
  const purchase = c.req.query("purchase")?.trim();
  const list = (k: string) =>
    (c.req.query(k) ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const batchIds = list("batches");
  const itemIds = list("items");
  let rows: LabelRow[];
  if (purchase) {
    if (!(await db.prepare("SELECT 1 FROM pharmacy_purchases WHERE id = ?").bind(purchase).first())) throw new ApiError(404, "Purchase not found");
    // The same batch can be on two lines of one bill: one label set with the packs added up.
    rows = (
      await db
        .prepare(
          `SELECT ${LABEL_COLS}, SUM(pl.packs + pl.free_packs) AS packs, MAX(pl.mrp_pack) AS mrp_pack
           FROM pharmacy_purchase_lines pl JOIN pharmacy_batches b ON b.id = pl.batch_id JOIN pharmacy_items i ON i.id = b.item_id
           WHERE pl.purchase_id = ? GROUP BY b.id ORDER BY MIN(pl.rowid)`,
        )
        .bind(purchase)
        .all<LabelRow>()
    ).results;
  } else if (batchIds.length) {
    if (batchIds.length > MAX_LABEL_BATCHES) throw new ApiError(422, `At most ${MAX_LABEL_BATCHES} batches at a time`);
    const found = (
      await db
        .prepare(`SELECT ${LABEL_COLS}, NULL AS packs, NULL AS mrp_pack FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE b.id IN (SELECT value FROM json_each(?))`)
        .bind(JSON.stringify(batchIds))
        .all<LabelRow>()
    ).results;
    const byId = new Map(found.map((r) => [r.batch_id, r]));
    rows = [...new Set(batchIds)].map((id) => byId.get(id)).filter((r): r is LabelRow => Boolean(r));
    if (!rows.length) throw new ApiError(404, "Batch not found");
  } else if (itemIds.length) {
    if (itemIds.length > MAX_LABEL_ITEMS) throw new ApiError(422, `At most ${MAX_LABEL_ITEMS} medicines at a time`);
    rows = await itemRows(db, itemIds, c.req.query("mode") === "batch" ? "batch" : "item");
    if (!rows.length) throw new ApiError(404, "Medicine not found");
  } else {
    throw new ApiError(422, "Choose a purchase, batches or medicines");
  }
  return c.json(await buildLabels(c, rows));
});

/** Bulk print: many medicines (too many for a link). Makes any missing codes. */
barcodeRoutes.post("/labels", manage, async (c) => {
  const body = await readJson(
    c,
    z.object({
      itemIds: z.array(z.string().min(1).max(40)).min(1, "Choose at least one medicine").max(MAX_LABEL_ITEMS, `At most ${MAX_LABEL_ITEMS} medicines at a time`),
      // batch: one label per batch in stock (with Exp / batch); item: the medicine only.
      mode: z.enum(["batch", "item"]).default("item"),
    }),
  );
  const rows = await itemRows(c.env.DB, body.itemIds, body.mode);
  if (!rows.length) throw new ApiError(404, "Medicine not found");
  return c.json(await buildLabels(c, rows));
});

// ─── Phone as scanner ──────────────────────────────────────────────────────

type PairRow = { id: string; user_id: string; label: string | null; phone_seen_at: string | null; created_at: string; expires_at: string };

const pairOut = (p: PairRow) => ({
  id: p.id,
  shortCode: p.id.slice(0, 6),
  label: p.label,
  phoneSeenAt: p.phone_seen_at,
  expiresAt: p.expires_at,
  status: p.phone_seen_at ? "connected" : "waiting",
});

/** The pairing, or 404 / 410. `who`: owner = only the computer that opened it; phone = owner or pharmacy staff. */
async function loadPair(c: Context<AppEnv>, id: string, who: "owner" | "phone") {
  if (!/^\d{6}-[\w-]{16,40}$/.test(id)) throw new ApiError(404, "Pairing not found");
  const p = await c.env.DB.prepare("SELECT * FROM scan_pairs WHERE id = ?").bind(id).first<PairRow>();
  const me = c.get("user");
  if (!p) throw new ApiError(404, "Pairing not found. Open “Phone as scanner” on the computer again.");
  if (who === "owner" && p.user_id !== me.id) throw new ApiError(404, "Pairing not found");
  if (who === "phone" && p.user_id !== me.id && !can(c, "pharmacy.manage")) throw new ApiError(403, "Log in on the phone with a pharmacy account");
  // 410: the pairing is over for good; the computer must open a new one.
  if (p.expires_at < nowIso()) throw new HTTPException(410, { message: "This pairing has expired. Open “Phone as scanner” on the computer again." });
  return p;
}

barcodeRoutes.post("/pairs", manage, async (c) => {
  const body = await readJson(c, z.object({ label: z.string().trim().max(60).optional() }));
  const db = c.env.DB;
  const me = c.get("user");
  const now = nowIso();
  if (!(await hitRateLimit(db, `scanpair:${me.id}`, 30, 60))) throw new ApiError(429, "Too many pairings. Please wait a bit.");
  let id = "";
  for (let i = 0; i < 8 && !id; i++) {
    const short = numericCode(6);
    const taken = await db.prepare("SELECT 1 FROM scan_pairs WHERE substr(id, 1, 7) = ? AND expires_at > ?").bind(`${short}-`, now).first();
    if (!taken) id = `${short}-${randomToken(15)}`;
  }
  if (!id) throw new ApiError(503, "Please try again");
  const expires = new Date(Date.now() + PAIR_HOURS * 3600_000).toISOString();
  await db
    .prepare("INSERT INTO scan_pairs (id, user_id, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, me.id, body.label || null, now, expires)
    .run();
  return c.json({ id, shortCode: id.slice(0, 6), expiresAt: expires }, 201);
});

/** From the phone: by the 6-digit code typed in, or by the id from the QR. Counts as the phone being seen. */
barcodeRoutes.post("/pairs/join", async (c) => {
  const body = await readJson(c, z.object({ shortCode: z.string().trim().regex(/^\d{6}$/, "Type the 6-digit code").optional(), id: z.string().max(60).optional() }).refine((b) => b.shortCode || b.id, "Type the 6-digit code"));
  const db = c.env.DB;
  const me = c.get("user");
  if (!(await hitRateLimit(db, `scanjoin:${me.id}`, 20, 10))) throw new ApiError(429, "Too many tries. Please wait 10 minutes.");
  let id = body.id;
  if (!id) {
    const row = await db
      .prepare("SELECT id FROM scan_pairs WHERE substr(id, 1, 7) = ? ORDER BY expires_at DESC LIMIT 1")
      .bind(`${body.shortCode}-`)
      .first<{ id: string }>();
    if (!row) throw new ApiError(404, "No computer is waiting with this code. Check the 6 digits on the computer screen.");
    id = row.id;
  }
  const p = await loadPair(c, id, "phone");
  const ts = nowIso();
  await db.prepare("UPDATE scan_pairs SET phone_seen_at = ? WHERE id = ?").bind(ts, p.id).run();
  return c.json(pairOut({ ...p, phone_seen_at: ts }));
});

barcodeRoutes.get("/pairs/:id", async (c) => {
  const p = await loadPair(c, c.req.param("id"), "owner");
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM scan_relay WHERE pair_id = ?").bind(p.id).first<{ n: number }>();
  return c.json({ ...pairOut(p), scans: n?.n ?? 0 });
});

barcodeRoutes.delete("/pairs/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const me = c.get("user");
  // Ending a pairing that is already gone (expired, closed in another tab) is fine.
  await db.batch([
    db.prepare("DELETE FROM scan_relay WHERE pair_id IN (SELECT id FROM scan_pairs WHERE id = ? AND user_id = ?)").bind(id, me.id),
    db.prepare("DELETE FROM scan_pairs WHERE id = ? AND user_id = ?").bind(id, me.id),
  ]);
  return c.json({ ok: true });
});

barcodeRoutes.post("/relay/:id", async (c) => {
  const body = await readJson(c, z.object({ code: z.string().min(1).max(500) }));
  const code = body.code.replace(/[\r\n]+$/g, "");
  if (!code.trim()) throw new ApiError(422, "Empty scan");
  const p = await loadPair(c, c.req.param("id"), "phone");
  const db = c.env.DB;
  // About 10 scans a second at most: a real scanner never goes faster, a stuck loop would.
  if (!(await hitRateLimit(db, `scanrelay:${p.id}`, 10, 1 / 60))) throw new ApiError(429, "Too fast. Wait a second.");
  const ts = nowIso();
  const [, row] = await db.batch([
    db.prepare("DELETE FROM scan_relay WHERE pair_id = ? AND created_at < ?").bind(p.id, new Date(Date.now() - RELAY_KEEP_MS).toISOString()),
    db.prepare("INSERT INTO scan_relay (pair_id, code, created_at) VALUES (?, ?, ?) RETURNING seq").bind(p.id, code, ts),
    db.prepare("UPDATE scan_pairs SET phone_seen_at = ? WHERE id = ?").bind(ts, p.id),
  ]);
  const seq = (row?.results[0] as { seq: number } | undefined)?.seq;
  return c.json({ seq }, 201);
});

barcodeRoutes.get("/relay/:id", async (c) => {
  const p = await loadPair(c, c.req.param("id"), "owner");
  const after = Math.max(0, Math.floor(Number(c.req.query("after") ?? 0)) || 0);
  const { results } = await c.env.DB.prepare("SELECT seq, code FROM scan_relay WHERE pair_id = ? AND seq > ? ORDER BY seq LIMIT 100")
    .bind(p.id, after)
    .all<{ seq: number; code: string }>();
  return c.json({ codes: results, phoneSeenAt: p.phone_seen_at, expiresAt: p.expires_at });
});
