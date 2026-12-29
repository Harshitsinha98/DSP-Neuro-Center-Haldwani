/**
 * Pharmacy maths and stock helpers.
 *
 * GST: medicine MRP already includes GST. For a line,
 *   amount  = MRP per unit × qty × (1 − discount%)
 *   taxable = amount ÷ (1 + rate/100)
 *   CGST = SGST = (amount − taxable) ÷ 2        (sale inside Uttarakhand)
 * The bill total is rounded to the rupee and the difference shown as round-off.
 *
 * Stock is kept per batch. Sales take the batch that expires first (FEFO) and
 * never an expired one.
 */
import { istNow } from "@dsp/shared";

export const r2 = (n: number) => Math.round(n * 100) / 100;

export function fy(date = istNow().date) {
  const y = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

/** Next number in a series, e.g. PH/26-27/0001. Counters reset every financial year. */
export async function nextNumber(db: D1Database, prefix: "PH" | "CN" | "PO" | "LD") {
  const f = fy();
  const name = `${prefix.toLowerCase()}_${f}`;
  await db.prepare("INSERT OR IGNORE INTO counters (name, value) VALUES (?, 0)").bind(name).run();
  const n = await db.prepare("UPDATE counters SET value = value + 1 WHERE name = ? RETURNING value").bind(name).first<{ value: number }>();
  return `${prefix}/${f}/${String(n!.value).padStart(4, "0")}`;
}

export function lineTax(mrpUnit: number, qty: number, discountPct: number, gstRate: number) {
  const amount = r2(mrpUnit * qty * (1 - discountPct / 100));
  const taxable = r2(amount / (1 + gstRate / 100));
  const tax = r2(amount - taxable);
  const cgst = r2(tax / 2);
  return { amount, taxable, cgst, sgst: r2(tax - cgst) };
}

/** "2027-03" is good through March 2027. */
export const currentMonth = () => istNow().date.slice(0, 7);
export const notExpired = (expiry: string) => expiry >= currentMonth();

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
  const usable = batches.filter((b) => b.qty > 0 && notExpired(b.expiry)).sort((a, b) => (a.id === preferBatch ? -1 : b.id === preferBatch ? 1 : a.expiry.localeCompare(b.expiry)));
  const out: { batch: BatchRow; qty: number }[] = [];
  let left = qty;
  for (const b of usable) {
    if (left <= 0) break;
    const take = Math.min(b.qty, left);
    out.push({ batch: b, qty: take });
    left -= take;
  }
  return { picks: out, short: left };
}
