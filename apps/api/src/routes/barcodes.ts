/**
 * Barcodes for Daksh Medical Store, Marg-style.
 *
 * - Own stickers: GET /labels gives every batch of a purchase (or a list of
 *   batches) its own Code 128 code DK0000001… (made once per batch, kept for
 *   ever) with what the sticker prints: name, batch, expiry, MRP.
 * - Phone as scanner: the counter computer opens a pairing (QR + 6-digit code),
 *   a phone logged into the portal sends each scan to /relay/:id, and the
 *   computer polls /relay/:id?after=<seq>. Pairings last 12 h; the daily
 *   retention job (lib/auth.ts sweepRetention) removes expired ones.
 *
 * Pair ids are "<6-digit short code>-<20 random chars>". The short code is what
 * staff type on the phone; it is unique among live pairs. Joining still needs a
 * login with pharmacy rights (or the same user), so 6 digits are enough.
 */
import { ownCode } from "@dsp/shared";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { numericCode, randomToken } from "../lib/crypto";
import { auditStmt, hitRateLimit, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { r2 } from "../services/pharmacy";

export const barcodeRoutes = new Hono<AppEnv>();
const manage = requirePermission("pharmacy.manage");

const PAIR_HOURS = 12;
/** Codes older than this are dropped from a pairing when the phone sends a new one. */
const RELAY_KEEP_MS = 30 * 60_000;
const MAX_LABEL_BATCHES = 200;

type LabelRow = {
  batch_id: string;
  item_id: string;
  name: string;
  strength: string;
  form: string;
  pack_size: number;
  unit: string;
  batch: string;
  expiry: string;
  mrp_unit: number;
  qty: number;
  packs: number | null;
  mrp_pack: number | null;
};

const LABEL_COLS = `b.id AS batch_id, b.item_id, i.name, i.strength, i.form, i.pack_size, i.unit, b.batch, b.expiry, b.mrp_unit, b.qty`;

/** Own codes for these batches; missing ones are made now. Map batchId → code. */
async function ensureOwnCodes(db: D1Database, rows: { batch_id: string; item_id: string }[], userId: string) {
  const ids = [...new Set(rows.map((r) => r.batch_id))];
  const read = async () => {
    const out = new Map<string, string>();
    if (!ids.length) return out;
    const { results } = await db
      .prepare(`SELECT code, batch_id FROM pharmacy_barcodes WHERE source = 'own' AND batch_id IN (${ids.map(() => "?").join(",")})`)
      .bind(...ids)
      .all<{ code: string; batch_id: string }>();
    for (const r of results) out.set(r.batch_id, r.code);
    return out;
  };
  const have = await read();
  const missing = ids.filter((id) => !have.has(id));
  if (!missing.length) return have;
  // Reserve a block of numbers in one write. Two staff opening the same labels at once
  // both reserve; the loser's inserts are ignored by the one-own-code-per-batch index and
  // its numbers are simply skipped (gaps are harmless).
  const top = await db
    .prepare("INSERT INTO counters (name, value) VALUES ('barcode_own', ?) ON CONFLICT(name) DO UPDATE SET value = value + excluded.value RETURNING value")
    .bind(missing.length)
    .first<{ value: number }>();
  if (!top) throw new ApiError(500, "Could not number the labels");
  const first = top.value - missing.length + 1;
  const itemOf = new Map(rows.map((r) => [r.batch_id, r.item_id]));
  const ts = nowIso();
  await db.batch([
    ...missing.map((bid, k) =>
      db
        .prepare("INSERT OR IGNORE INTO pharmacy_barcodes (code, item_id, batch_id, pack_units, source, created_by, created_at) VALUES (?, ?, ?, 0, 'own', ?, ?)")
        .bind(ownCode(first + k), itemOf.get(bid)!, bid, userId, ts),
    ),
    auditStmt(db, userId, "barcode_labels", "pharmacy", null, { created: missing.length, from: ownCode(first) }),
  ]);
  return read();
}

barcodeRoutes.get("/labels", manage, async (c) => {
  const db = c.env.DB;
  const purchase = c.req.query("purchase")?.trim();
  const batchIds = (c.req.query("batches") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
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
        .prepare(`SELECT ${LABEL_COLS}, NULL AS packs, NULL AS mrp_pack FROM pharmacy_batches b JOIN pharmacy_items i ON i.id = b.item_id WHERE b.id IN (${batchIds.map(() => "?").join(",")})`)
        .bind(...batchIds)
        .all<LabelRow>()
    ).results;
    const byId = new Map(found.map((r) => [r.batch_id, r]));
    rows = [...new Set(batchIds)].map((id) => byId.get(id)).filter((r): r is LabelRow => Boolean(r));
    if (!rows.length) throw new ApiError(404, "Batch not found");
  } else {
    throw new ApiError(422, "Choose a purchase or batches");
  }

  const codes = await ensureOwnCodes(db, rows, c.get("user").id);
  const itemIds = [...new Set(rows.map((r) => r.item_id))];
  const mfr = itemIds.length
    ? (
        await db
          .prepare(`SELECT code, item_id, pack_units FROM pharmacy_barcodes WHERE source = 'mfr' AND item_id IN (${itemIds.map(() => "?").join(",")}) ORDER BY created_at`)
          .bind(...itemIds)
          .all<{ code: string; item_id: string; pack_units: number }>()
      ).results
    : [];
  const st = await db.prepare("SELECT value FROM settings WHERE key = 'pharmacy'").first<{ value: string }>();
  const storeName = (JSON.parse(st?.value ?? "{}") as { storeName?: string }).storeName || "Daksh Medical Store";

  const labels = rows.map((r) => {
    const pack = Math.max(1, r.pack_size || 1);
    const packs = r.packs != null ? Math.ceil(r.packs) : Math.ceil(r.qty / pack);
    return {
      code: codes.get(r.batch_id)!,
      batchId: r.batch_id,
      itemId: r.item_id,
      name: r.name,
      strength: r.strength,
      form: r.form,
      packSize: pack,
      unit: r.unit,
      batch: r.batch,
      expiry: r.expiry,
      mrpPack: r2(r.mrp_pack ?? r.mrp_unit * pack),
      mrpUnit: r2(r.mrp_unit),
      stock: r.qty,
      suggestedCopies: Math.min(200, Math.max(1, packs)),
      mfrCodes: mfr.filter((m) => m.item_id === r.item_id).map((m) => ({ code: m.code, packUnits: m.pack_units })),
    };
  });
  return c.json({ store: { name: storeName }, labels });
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
