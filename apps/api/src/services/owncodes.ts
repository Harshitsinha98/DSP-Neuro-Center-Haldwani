/**
 * Our own QR / barcode codes (DK0000001…) for Daksh Medical Store.
 *
 * Every medicine has a STRIP code and a BOX code (batch_id NULL), made when the
 * medicine is created or imported, or the first time they are needed for an
 * older medicine. Printing labels for a batch makes that batch's own strip and
 * box codes, so the Exp / batch printed on the sticker is the batch that is sold.
 *
 * Codes from migration 0020 (one per batch, pack_kind NULL) count as strip codes.
 */
import { ownCode } from "@dsp/shared";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError } from "../lib/http";

export type PackKind = "strip" | "box";
export type OwnTarget = { itemId: string; batchId?: string | null };
export type OwnPair = { strip: string; box: string };

/** Map key for a medicine (+ batch). */
export const ownKey = (itemId: string, batchId?: string | null) => `${itemId}|${batchId ?? ""}`;

async function readOwn(db: D1Database, itemIds: string[]) {
  const out = new Map<string, Partial<OwnPair>>();
  if (!itemIds.length) return out;
  const { results } = await db
    .prepare(
      `SELECT code, item_id, batch_id, COALESCE(pack_kind, 'strip') AS kind FROM pharmacy_barcodes
       WHERE source = 'own' AND item_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, code`,
    )
    .bind(JSON.stringify(itemIds))
    .all<{ code: string; item_id: string; batch_id: string | null; kind: PackKind }>();
  for (const r of results) {
    const k = ownKey(r.item_id, r.batch_id);
    const cur = out.get(k) ?? {};
    // The oldest code of each kind wins (it is the one already printed).
    if (!cur[r.kind]) cur[r.kind] = r.code;
    out.set(k, cur);
  }
  return out;
}

/**
 * Strip and box codes for these medicines / batches; missing ones are made now.
 * Race-safe: two calls at once both reserve numbers, the unique index keeps one
 * code per medicine + batch + kind and the loser's numbers are simply skipped.
 * Returns ownKey(itemId, batchId) → { strip, box }.
 */
export async function ensureOwnCodes(db: D1Database, targets: OwnTarget[], userId: string): Promise<Map<string, OwnPair>> {
  const uniq = new Map<string, OwnTarget>();
  for (const t of targets) uniq.set(ownKey(t.itemId, t.batchId), { itemId: t.itemId, batchId: t.batchId ?? null });
  const itemIds = [...new Set([...uniq.values()].map((t) => t.itemId))];
  let have = await readOwn(db, itemIds);
  // A second round covers numbers that clash with a code typed in by hand.
  for (let round = 0; round < 3; round++) {
    // Strips first, then boxes: a purchase's strip labels get consecutive numbers.
    const missing: { t: OwnTarget; kind: PackKind }[] = [];
    for (const kind of ["strip", "box"] as const) {
      for (const [k, t] of uniq) if (!have.get(k)?.[kind]) missing.push({ t, kind });
    }
    if (!missing.length) break;
    const top = await db
      .prepare("INSERT INTO counters (name, value) VALUES ('barcode_own', ?) ON CONFLICT(name) DO UPDATE SET value = value + excluded.value RETURNING value")
      .bind(missing.length)
      .first<{ value: number }>();
    if (!top) throw new ApiError(500, "Could not number the labels");
    const first = top.value - missing.length + 1;
    const ts = nowIso();
    const rows = missing.map((m, i) => ({ c: ownCode(first + i), i: m.t.itemId, b: m.t.batchId ?? null, k: m.kind }));
    // One statement for any number of codes. Medicines or batches that don't exist are skipped by the joins.
    await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO pharmacy_barcodes (code, item_id, batch_id, pack_units, source, pack_kind, created_by, created_at)
           SELECT json_extract(j.value, '$.c'), i.id, json_extract(j.value, '$.b'), 0, 'own', json_extract(j.value, '$.k'), ?, ?
           FROM json_each(?) j JOIN pharmacy_items i ON i.id = json_extract(j.value, '$.i')
           WHERE json_extract(j.value, '$.b') IS NULL OR EXISTS (SELECT 1 FROM pharmacy_batches b WHERE b.id = json_extract(j.value, '$.b') AND b.item_id = i.id)`,
        )
        .bind(userId, ts, JSON.stringify(rows)),
      ...(round === 0 ? [auditStmt(db, userId, "barcode_own_codes", "pharmacy", null, { created: missing.length, from: ownCode(first) })] : []),
    ]);
    have = await readOwn(db, itemIds);
  }
  const out = new Map<string, OwnPair>();
  for (const k of uniq.keys()) {
    const p = have.get(k);
    if (p?.strip && p.box) out.set(k, { strip: p.strip, box: p.box });
  }
  return out;
}
