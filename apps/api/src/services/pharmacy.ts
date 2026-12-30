/**
 * Pharmacy maths and stock helpers.
 *
 * GST: medicine MRP already includes GST. For a line,
 *   amount  = MRP per unit × qty × (1 − discount%)
 *   taxable = amount ÷ (1 + rate/100)
 *   CGST = SGST = (amount − taxable) ÷ 2        (sale inside Uttarakhand)
 * The bill total is rounded to the rupee and the difference shown as round-off.
 * Only a regular GST-registered store charges tax; a composition or
 * unregistered store bills the same MRP with no tax split (taxable = amount).
 *
 * MRP per unit is kept unrounded (pack MRP ÷ units per pack) and the line
 * amount is rounded to paise once, so a full strip costs exactly its MRP.
 *
 * Stock is kept per batch. Sales take the batch that expires first (FEFO) and
 * never one that expires this month or earlier.
 */
import { istNow } from "@dsp/shared";
import { nowIso } from "../lib/db";

export const r2 = (n: number) => Math.round(n * 100) / 100;

export function fy(date = istNow().date) {
  const y = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

/** Next number in a series, e.g. PH/26-27/0001. Counters reset every financial year. */
export async function nextNumber(db: D1Database, prefix: "PH" | "CN" | "PO" | "LD" | "DN") {
  const f = fy();
  const name = `${prefix.toLowerCase()}_${f}`;
  await db.prepare("INSERT OR IGNORE INTO counters (name, value) VALUES (?, 0)").bind(name).run();
  const n = await db.prepare("UPDATE counters SET value = value + 1 WHERE name = ? RETURNING value").bind(name).first<{ value: number }>();
  return `${prefix}/${f}/${String(n!.value).padStart(4, "0")}`;
}

/**
 * Run the statements that use a document number just taken. If they fail, the
 * number is written to number_voids (so the GST document summary explains the
 * gap) and the error is passed on.
 */
export async function batchWithNumber(db: D1Database, stmts: D1PreparedStatement[], series: string, number: string) {
  try {
    return await db.batch(stmts);
  } catch (err) {
    await db
      .prepare("INSERT OR IGNORE INTO number_voids (series, number, reason, created_at) VALUES (?, ?, ?, ?)")
      .bind(series, number, String((err as Error)?.message ?? err).slice(0, 200), nowIso())
      .run()
      .catch(() => {});
    throw err;
  }
}

/**
 * A statement that makes the whole batch fail when the statement just before
 * it changed no row (a conditional UPDATE lost a race or a double tap).
 * json('…') on a non-JSON string raises "malformed JSON".
 */
export const assertChanged = (db: D1Database) => db.prepare("SELECT json(CASE WHEN changes() = 0 THEN 'guard' ELSE '1' END)");
export const isGuardError = (err: unknown) => /malformed JSON/i.test(String(err));

export type TaxMode = "regular" | "composition" | "unregistered";

export function lineTax(mrpUnit: number, qty: number, discountPct: number, gstRate: number, mode: TaxMode = "regular") {
  const amount = r2(mrpUnit * qty * (1 - discountPct / 100));
  if (mode !== "regular") return { amount, taxable: amount, cgst: 0, sgst: 0 };
  const taxable = r2(amount / (1 + gstRate / 100));
  const tax = r2(amount - taxable);
  const cgst = r2(tax / 2);
  return { amount, taxable, cgst, sgst: r2(tax - cgst) };
}

/**
 * MRP per unit for a batch. Batches saved before MRP was kept unrounded hold
 * r2(pack MRP ÷ pack size); when that matches the medicine's pack MRP, use
 * the exact value so 15 tablets of a ₹100 strip of 15 cost ₹100, not ₹100.05.
 */
export function exactUnitMrp(batchMrpUnit: number, packMrp: number | null, packSize: number) {
  if (packMrp && packSize > 0) {
    const exact = packMrp / packSize;
    if (Math.abs(exact - batchMrpUnit) < 0.005) return exact;
  }
  return batchMrpUnit;
}

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** GSTIN format and its check character (the standard mod-36 scheme). */
export function gstinValid(gstin: string) {
  const g = gstin.trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = GSTIN_CHARS.indexOf(g[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === g[14];
}

/** "2027-03" is good through March 2027. */
export const currentMonth = () => istNow().date.slice(0, 7);
export const notExpired = (expiry: string) => expiry >= currentMonth();
/** Sold only if it expires after this month: a strip expiring this month may run out mid-course. */
export const sellable = (expiry: string) => expiry > currentMonth();

/** Units per day from a dose like 1-0-1, ½-0-½, 1-1-1-1. SOS and free text give null. */
export function unitsPerDay(dose: string): number | null {
  const parts = dose.trim().split(/\s*-\s*/);
  if (parts.length < 2 || parts.length > 4) return null;
  let sum = 0;
  for (const p of parts) {
    const n = p === "½" ? 0.5 : p === "¼" ? 0.25 : Number(p);
    if (!Number.isFinite(n)) return null;
    sum += n;
  }
  return sum || null;
}

/** "5 days", "2 weeks", "1 month", "3 months", "10 din" → days. */
export function durationDays(duration: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*(d|day|days|din|w|wk|week|weeks|hafte?|m|mo|month|months|mahin[ae]?)?\b/i.exec(duration.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const u = (m[2] ?? "d").toLowerCase();
  if (u.startsWith("w") || u.startsWith("haft")) return n * 7;
  if (u.startsWith("m")) return n * 30;
  return n;
}

const COUNTED = new Set(["tablet", "capsule"]);

/** How many units to give for a prescribed medicine. Bottles, tubes and vials default to 1. */
export function suggestedQty(form: string, dose: string, duration: string) {
  if (!COUNTED.has(form)) return 1;
  const perDay = unitsPerDay(dose);
  const days = durationDays(duration);
  if (!perDay || !days) return null;
  return Math.ceil(perDay * days);
}

export type BatchRow = { id: string; item_id: string; batch: string; expiry: string; mrp_unit: number; cost_unit: number; gst_rate: number; qty: number };

/** Pick batches for `qty` units, first-expiring first. Throws when stock is short. */
export function allocate(batches: BatchRow[], qty: number, preferBatch?: string) {
  const usable = batches.filter((b) => b.qty > 0 && sellable(b.expiry)).sort((a, b) => (a.id === preferBatch ? -1 : b.id === preferBatch ? 1 : a.expiry.localeCompare(b.expiry)));
  const out: { batch: BatchRow; qty: number }[] = [];
  let left = qty;
  for (const b of usable) {
    if (left <= 0) break;
    const take = Math.min(b.qty, left);
    out.push({ batch: b, qty: take });
    left -= take;
  }
  // Stock that is only short because some of it expires this month gets its own message.
  const thisMonth = batches.filter((b) => b.qty > 0 && b.expiry === currentMonth()).reduce((s, b) => s + b.qty, 0);
  return { picks: out, short: left, nearExpiryOnly: left > 0 && thisMonth >= left };
}

/** Money rules from Settings → Billing rules (agent B's key), with the approved defaults. */
export type BillingRules = { discountCapPct: number; pharmacyDiscountCapPct: number; requireUtr: boolean; returnDays: number };
export async function billingRules(db: D1Database): Promise<BillingRules> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'billing'").first<{ value: string }>();
  let v: Partial<BillingRules> = {};
  try {
    v = JSON.parse(r?.value ?? "{}");
  } catch {
    // Fall back to defaults.
  }
  return { discountCapPct: v.discountCapPct ?? 10, pharmacyDiscountCapPct: v.pharmacyDiscountCapPct ?? 20, requireUtr: v.requireUtr ?? true, returnDays: v.returnDays ?? 7 };
}
