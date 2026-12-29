import { DEPARTMENTS, addDays, isDate, istNow } from "@dsp/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../lib/auth";
import { auditStmt, nowIso } from "../lib/db";
import { ApiError, readJson } from "../lib/http";
import { firmSplit, type LabLine } from "../services/lab";
import { accessFor } from "../services/doctors";
import { dayCollections, istDateSql, type Item } from "./billing";

export const reportRoutes = new Hono<AppEnv>();

// Reports list every patient (names, phones, bills). A doctor limited to assigned
// patients or with hidden sections doesn't get them, whatever their permissions.
// Mounted at /reports, so this also covers /reports/collections and /reports/lab in billing.ts.
reportRoutes.use("*", async (c, next) => {
  if ((await accessFor(c)).restricted) throw new ApiError(403, "Reports are not available for your account");
  await next();
});

/** Readable names for audit actions in the audit viewer. */
const AUDIT_LABELS: Record<string, string> = {
  "view:patient": "opened patient file",
  "download:attachment": "downloaded file",
  "view:prescription": "opened prescription",
  "view:lab_invoice": "opened Lotus invoice",
  "fee_change:service": "changed service fee",
  "auto_cancel:appointment": "auto-cancelled unconfirmed booking",
};
const auditLabel = (action: string, entity: string) => AUDIT_LABELS[`${action}:${entity}`] ?? `${action.replace(/_/g, " ")} ${entity.replace(/_/g, " ")}`;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** ?from&to (IST dates), defaulting to today. */
function range(c: Context<AppEnv>, defaultDays = 1) {
  const to = c.req.query("to") ?? istNow().date;
  const from = c.req.query("from") ?? addDays(to, -(defaultDays - 1));
  if (!isDate(from) || !isDate(to) || from > to) throw new ApiError(422, "Invalid date range");
  return { from, to };
}

reportRoutes.get("/summary", requirePermission("reports.view"), async (c) => {
  const to = c.req.query("to") ?? istNow().date;
  const from = c.req.query("from") ?? addDays(to, -29);
  if (!isDate(from) || !isDate(to) || from > to) throw new ApiError(422, "Invalid date range");
  const db = c.env.DB;
  const [byDay, byService, bySource, newPatients, followupsDue, charges, revenue] = await Promise.all([
    db
      .prepare("SELECT date, status, COUNT(*) AS n FROM appointments WHERE date BETWEEN ? AND ? GROUP BY date, status ORDER BY date")
      .bind(from, to)
      .all(),
    db
      .prepare(
        `SELECT s.name_en, s.name_hi, s.fee, COUNT(*) AS n, SUM(CASE WHEN a.status = 'completed' THEN 1 ELSE 0 END) AS completed,
                SUM(CASE WHEN a.status = 'completed' AND a.is_followup = 0 THEN 1 ELSE 0 END) AS paid_visits
         FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.date BETWEEN ? AND ? GROUP BY s.id ORDER BY n DESC`,
      )
      .bind(from, to)
      .all(),
    db.prepare("SELECT source, COUNT(*) AS n FROM appointments WHERE date BETWEEN ? AND ? GROUP BY source").bind(from, to).all(),
    db.prepare(`SELECT COUNT(*) AS n FROM patients WHERE ${istDateSql("created_at")} BETWEEN ? AND ?`).bind(from, to).first<{ n: number }>(),
    db
      .prepare(
        `SELECT v.followup_date, p.id, p.uid, p.name, p.phone FROM visits v JOIN patients p ON p.id = v.patient_id
         WHERE v.followup_date BETWEEN ? AND ? ORDER BY v.followup_date LIMIT 100`,
      )
      .bind(istNow().date, addDays(istNow().date, 7))
      .all(),
    db
      .prepare(
        `SELECT t.department, COUNT(*) AS n, SUM(t.amount) AS total FROM tasks t JOIN appointments a ON a.id = t.appointment_id
         WHERE a.date BETWEEN ? AND ? AND t.status IN ('done','verified','awaiting_report') AND t.amount IS NOT NULL GROUP BY t.department ORDER BY total DESC`,
      )
      .bind(from, to)
      .all(),
    // Money actually billed (live bills), not an estimate from fees.
    db.prepare("SELECT COUNT(*) AS bills, COALESCE(SUM(total), 0) AS total FROM bills WHERE cancelled = 0 AND date BETWEEN ? AND ?").bind(from, to).first<{ bills: number; total: number }>(),
  ]);
  return c.json({
    from,
    to,
    byDay: byDay.results,
    byService: byService.results,
    bySource: bySource.results,
    newPatients: newPatients?.n ?? 0,
    followupsNextWeek: followupsDue.results,
    charges: charges.results,
    revenue: { bills: revenue?.bills ?? 0, total: revenue?.total ?? 0 },
  });
});

reportRoutes.get("/audit", requirePermission("audit.view"), async (c) => {
  const before = Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER);
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.at, l.action, l.entity, l.entity_id, l.detail, u.name AS user_name, u.role AS user_role
     FROM audit_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.id < ? ORDER BY l.id DESC LIMIT 100`,
  )
    .bind(before)
    .all<{ action: string; entity: string }>();
  return c.json({ entries: results.map((e) => ({ ...e, label: auditLabel(e.action, e.entity) })) });
});

// ─── Bills in a date range, counted the way the day report counts them ─────

type RangeBill = { id: string; number: string; date: string; items: string; discount: number; total: number; cash: number; upi: number; card: number; online: number; cancelled: number; cancelled_date: string | null; lab_number: string | null; lab_total: number | null };

/**
 * Bills made in the range (except those cancelled on the day they were
 * made), and bills cancelled in the range that were made on an earlier day
 * (subtracted). The same rule as the day collections, so the sums agree.
 */
async function rangeBills(db: D1Database, from: string, to: string) {
  const { results } = await db
    .prepare(
      `SELECT b.id, b.number, b.date, b.items, b.discount, b.total, b.cash, b.upi, b.card, b.online, b.cancelled, ${istDateSql("b.cancelled_at")} AS cancelled_date,
              l.number AS lab_number, l.total AS lab_total
       FROM bills b LEFT JOIN lab_invoices l ON l.bill_id = b.id
       WHERE b.date BETWEEN ? AND ? OR (b.cancelled = 1 AND ${istDateSql("b.cancelled_at")} BETWEEN ? AND ?)
       ORDER BY b.created_at`,
    )
    .bind(from, to, from, to)
    .all<RangeBill>();
  const counted = results.filter((b) => b.date >= from && b.date <= to && (!b.cancelled || (b.cancelled_date && b.cancelled_date > b.date)));
  const minus = results.filter((b) => b.cancelled && b.cancelled_date && b.cancelled_date >= from && b.cancelled_date <= to && b.cancelled_date > b.date);
  return { counted, minus };
}

const items = (b: { items: string }) => JSON.parse(b.items) as Item[];
const PH_RE = /PH\/\d\d-\d\d\/\d+/;

/**
 * Money DSP's reception collected for Lotus Diagnostic (its invoices) and Daksh
 * Medical Store (checkout medicines, and pharmacy QR payments that went into
 * DSP's UPI / Razorpay), less cancellations: what DSP owes each firm.
 */
reportRoutes.get("/settlement", requirePermission("reports.view"), async (c) => {
  const { from, to } = range(c);
  const db = c.env.DB;
  const { counted, minus } = await rangeBills(db, from, to);
  const firm = () => ({ gross: 0, cancelled: 0, net: 0, documents: [] as { number: string | null; bill: string; date: string; amount: number; cancelledOn: string | null }[] });
  const dsp = firm();
  const lotus = firm();
  const daksh = firm();
  const add = (b: RangeBill, sign: 1 | -1) => {
    const s = firmSplit(items(b), b.discount);
    const lot = b.lab_total ?? s.lotus;
    const key = sign === 1 ? "gross" : "cancelled";
    dsp[key] += s.clinic;
    lotus[key] += lot;
    daksh[key] += s.daksh;
    const cancelledOn = b.cancelled ? b.cancelled_date : null;
    if (lot) lotus.documents.push({ number: b.lab_number, bill: b.number, date: sign === 1 ? b.date : b.cancelled_date!, amount: sign * lot, cancelledOn });
    for (const i of items(b).filter((x) => x.source === "pharmacy")) daksh.documents.push({ number: PH_RE.exec(i.label)?.[0] ?? null, bill: b.number, date: sign === 1 ? b.date : b.cancelled_date!, amount: sign * i.amount, cancelledOn });
  };
  for (const b of counted) add(b, 1);
  for (const b of minus) add(b, -1);
  // Pharmacy bills paid by QR into DSP's accounts (no Daksh UPI ID set, or Razorpay).
  const { results: qr } = await db
    .prepare(
      `SELECT c.id, c.amount, c.method, ${istDateSql("c.paid_at")} AS date, s.number FROM collect_requests c LEFT JOIN pharmacy_sales s ON s.id = c.used_by
       WHERE c.purpose = 'pharmacy' AND c.firm = 'dsp' AND c.status = 'used' AND ${istDateSql("c.paid_at")} BETWEEN ? AND ?`,
    )
    .bind(from, to)
    .all<{ id: string; amount: number; method: string; date: string; number: string | null }>();
  const viaQr = qr.reduce((s, q) => s + q.amount, 0);
  for (const f of [dsp, lotus, daksh]) f.net = r2(f.gross - f.cancelled);
  return c.json({
    from,
    to,
    dsp,
    lotus: { ...lotus, toTransfer: lotus.net },
    daksh: { ...daksh, qrIntoDsp: { total: viaQr, payments: qr }, toTransfer: r2(daksh.net + viaQr) },
  });
});

// ─── UPI / card check ──────────────────────────────────────────────────────

/** Every QR request of the day, UPI / card amounts on bills with their references, and payments no bill used. */
reportRoutes.get("/reconciliation", requirePermission("reports.view"), async (c) => {
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const db = c.env.DB;
  const qrCols = `c.id, c.purpose, c.firm, c.amount, c.method, c.status, c.utr, c.payment_id, c.refund_id, c.created_at, c.paid_at, c.used_by, c.ref_id,
                  u.name AS created_name, b.number AS bill_number, b.cancelled AS bill_cancelled, COALESCE(s.number, s2.number) AS sale_number`;
  // Pharmacy sales made before used_by was recorded are found by their payment reference.
  const qrFrom = `FROM collect_requests c LEFT JOIN users u ON u.id = c.created_by LEFT JOIN bills b ON b.id = c.used_by LEFT JOIN pharmacy_sales s ON s.id = c.used_by
                  LEFT JOIN pharmacy_sales s2 ON c.used_by IS NULL AND c.status = 'used' AND c.purpose = 'pharmacy'
                    AND s2.pay_ref = (CASE WHEN c.method = 'razorpay_qr' THEN 'Razorpay QR' ELSE 'UPI QR' END || COALESCE(' · ' || COALESCE(c.payment_id, c.utr), ''))`;
  const { results: requests } = await db
    .prepare(`SELECT ${qrCols} ${qrFrom} WHERE ${istDateSql("c.created_at")} = ? OR ${istDateSql("c.paid_at")} = ? ORDER BY c.created_at`)
    .bind(date, date)
    .all<Record<string, any>>();
  const { results: bills } = await db
    .prepare(
      `SELECT b.id, b.number, b.upi, b.card, b.pay_ref, b.cancelled, b.created_at, p.name AS patient_name, u.name AS created_name,
              (SELECT c.id FROM collect_requests c WHERE c.used_by = b.id) AS collect_id
       FROM bills b JOIN patients p ON p.id = b.patient_id LEFT JOIN users u ON u.id = b.created_by
       WHERE b.date = ? AND (b.upi > 0 OR b.card > 0) ORDER BY b.created_at`,
    )
    .bind(date)
    .all<{ id: string; number: string; upi: number; card: number; pay_ref: string | null; cancelled: number; collect_id: string | null }>();
  // Needs a look, whatever the day: money received that no bill used.
  const { results: attention } = await db
    .prepare(`SELECT ${qrCols} ${qrFrom} WHERE c.status IN ('paid','paid_orphan') ORDER BY c.created_at DESC LIMIT 200`)
    .all<Record<string, any>>();
  const live = bills.filter((b) => !b.cancelled);
  const sum = (list: typeof live, f: (b: (typeof live)[number]) => number) => list.reduce((s, b) => s + f(b), 0);
  return c.json({
    date,
    requests,
    bills: bills.map((b) => ({ ...b, cancelled: b.cancelled === 1, missingRef: !b.collect_id && !b.pay_ref })),
    attention,
    totals: {
      upiByQr: sum(live, (b) => (b.collect_id ? b.upi : 0)),
      upiOther: sum(live, (b) => (b.collect_id ? 0 : b.upi)),
      card: sum(live, (b) => b.card),
      missingRef: live.filter((b) => !b.collect_id && !b.pay_ref).length,
      qrPaidByFirm: Object.entries(
        requests.filter((r) => ["paid", "used", "paid_orphan"].includes(r.status)).reduce<Record<string, number>>((m, r) => ((m[r.firm] = (m[r.firm] ?? 0) + r.amount), m), {}),
      ).map(([firm, total]) => ({ firm, total })),
    },
  });
});

// ─── Unbilled visits and unused prepayments ────────────────────────────────

reportRoutes.get("/unbilled", requirePermission("reports.view"), async (c) => {
  const { from, to } = range(c, 30);
  const db = c.env.DB;
  const today = istNow().date;
  const live = "EXISTS (SELECT 1 FROM bills b WHERE b.appointment_id = a.id AND b.cancelled = 0)";
  // Finished (or left over from an earlier day) with charges and no bill.
  const { results: visits } = await db
    .prepare(
      `SELECT a.id, a.date, a.status, a.stage, a.token_no, s.code AS service_code, s.name_en AS service_name, p.id AS patient_id, p.name AS patient_name, p.uid AS patient_uid, p.phone AS patient_phone,
              (SELECT COALESCE(SUM(t.amount), 0) FROM tasks t WHERE t.appointment_id = a.id AND t.status IN ('done','verified','awaiting_report') AND t.kind IN ('test','pharmacy','consult')) AS charges,
              (SELECT COUNT(*) FROM bills b WHERE b.appointment_id = a.id AND b.cancelled = 1) AS cancelled_bills
       FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN services s ON s.id = a.service_id
       WHERE a.date BETWEEN ? AND ? AND a.status NOT IN ('cancelled','no_show') AND NOT ${live}
         AND (a.status = 'completed' OR (a.date < ? AND a.stage IS NOT NULL))
         AND EXISTS (SELECT 1 FROM tasks t WHERE t.appointment_id = a.id AND t.status IN ('done','verified','awaiting_report') AND t.kind IN ('test','pharmacy','consult') AND (t.amount > 0 OR t.items IS NOT NULL))
       ORDER BY a.date, a.token_no`,
    )
    .bind(from, to, today)
    .all();
  // Visits completed with "Complete without bill" while tasks were open, or with no bill at all.
  const { results: forced } = await db
    .prepare(
      `SELECT l.at, l.detail, u.name AS user_name, a.id, a.date, a.status, a.token_no, s.code AS service_code, p.name AS patient_name, p.uid AS patient_uid,
              ${live} AS billed
       FROM audit_log l JOIN appointments a ON a.id = l.entity_id JOIN patients p ON p.id = a.patient_id JOIN services s ON s.id = a.service_id LEFT JOIN users u ON u.id = l.user_id
       WHERE l.action = 'complete_visit' AND l.entity = 'appointment' AND (json_extract(l.detail, '$.forced') = 1 OR json_extract(l.detail, '$.unbilled') > 0)
         AND ${istDateSql("l.at")} BETWEEN ? AND ?
       ORDER BY l.at`,
    )
    .bind(from, to)
    .all();
  // Paid online but not (fully) used on a bill.
  const { results: prepaid } = await db
    .prepare(
      `SELECT y.id, y.amount, y.payment_id, y.paid_at, a.id AS appointment_id, a.date, a.status, a.token_no, s.code AS service_code, p.name AS patient_name, p.uid AS patient_uid,
              b.number AS bill_number, b.online AS applied
       FROM payments y JOIN appointments a ON a.id = y.appointment_id JOIN patients p ON p.id = y.patient_id JOIN services s ON s.id = a.service_id
       LEFT JOIN bills b ON b.appointment_id = a.id AND b.cancelled = 0
       WHERE y.status = 'paid' AND a.date BETWEEN ? AND ? AND a.date <= ? AND (b.id IS NULL OR b.online < y.amount)
         AND NOT (a.date = ? AND b.id IS NULL AND a.status NOT IN ('completed','cancelled','no_show'))
       ORDER BY a.date`,
    )
    .bind(from, to, today, today)
    .all<{ amount: number; applied: number | null }>();
  return c.json({
    from,
    to,
    visits,
    forced: forced.map((f: any) => ({ ...f, billed: f.billed === 1 })),
    prepaid: prepaid.map((p) => ({ ...p, unapplied: p.amount - (p.applied ?? 0) })),
  });
});

// ─── GST document summary (GSTR-1 Table 13) ───────────────────────────────

/**
 * Per series and financial year: first and last number issued in the range,
 * how many, how many cancelled, numbers taken but never used (voided), and
 * numbers missing altogether.
 */
reportRoutes.get("/documents", requirePermission("reports.view"), async (c) => {
  const { from, to } = range(c);
  const db = c.env.DB;
  const q = (sql: string) => db.prepare(sql).bind(from, to).all<{ number: string; cancelled: number }>().then((r) => r.results);
  const [dsp, ld, ph, cn, dn, voids] = await Promise.all([
    q("SELECT number, cancelled FROM bills WHERE date BETWEEN ? AND ?"),
    q("SELECT number, CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END AS cancelled FROM lab_invoices WHERE date BETWEEN ? AND ?"),
    q("SELECT number, CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END AS cancelled FROM pharmacy_sales WHERE date BETWEEN ? AND ?"),
    q(`SELECT number, 0 AS cancelled FROM pharmacy_returns WHERE COALESCE(date, ${istDateSql("created_at")}) BETWEEN ? AND ?`),
    q("SELECT number, 0 AS cancelled FROM pharmacy_purchase_returns WHERE date BETWEEN ? AND ?"),
    db.prepare(`SELECT series, number, reason FROM number_voids WHERE ${istDateSql("created_at")} BETWEEN ? AND ?`).bind(from, to).all<{ series: string; number: string; reason: string | null }>().then((r) => r.results),
  ]);
  const NAMES: Record<string, string> = { DSP: "DSP Neuro Center receipts", LD: "Lotus Diagnostic invoices", PH: "Daksh Medical Store invoices", CN: "Daksh credit notes", DN: "Daksh debit notes (purchase returns)" };
  const seq = (n: string) => Number(/\/(\d+)$/.exec(n)?.[1] ?? 0);
  const prefix = (n: string) => n.replace(/\/\d+$/, "");
  const series: { series: string; name: string; prefix: string; first: string; last: string; issued: number; cancelled: number; voided: string[]; missing: number }[] = [];
  for (const [code, rows] of [["DSP", dsp], ["LD", ld], ["PH", ph], ["CN", cn], ["DN", dn]] as const) {
    const groups = new Map<string, { number: string; cancelled: number; void?: boolean }[]>();
    for (const r of rows) groups.set(prefix(r.number), [...(groups.get(prefix(r.number)) ?? []), r]);
    for (const v of voids.filter((x) => x.series === code)) groups.set(prefix(v.number), [...(groups.get(prefix(v.number)) ?? []), { number: v.number, cancelled: 0, void: true }]);
    for (const [p, list] of groups) {
      list.sort((a, b) => seq(a.number) - seq(b.number));
      const issued = list.filter((x) => !x.void);
      const voided = list.filter((x) => x.void).map((x) => x.number);
      const span = seq(list[list.length - 1]!.number) - seq(list[0]!.number) + 1;
      series.push({ series: code, name: NAMES[code]!, prefix: p, first: list[0]!.number, last: list[list.length - 1]!.number, issued: issued.length, cancelled: issued.filter((x) => x.cancelled).length, voided, missing: Math.max(0, span - list.length) });
    }
  }
  return c.json({ from, to, series });
});

// ─── Owner's business report ───────────────────────────────────────────────

const DEPT_NAMES: Record<string, string> = { opd: "OPD consultation", consult: "Other doctors' consults", extra: "Extra items", diagnostics: "Diagnostics (booked)", pharmacy: "Medicines (Daksh, checkout)" };
const deptOf = (i: Item) => i.dept ?? (i.source === "service" ? "opd" : i.source === "consult" ? "consult" : i.source === "pharmacy" ? "pharmacy" : i.source === "test" || i.source === "lab" ? "lab_other" : i.source === "procedure" ? "procedure" : "extra");
const deptName = (k: string) => DEPT_NAMES[k] ?? DEPARTMENTS[k as keyof typeof DEPARTMENTS]?.en ?? (k === "lab_other" ? "Tests (Lotus, other)" : k === "procedure" ? "Procedures" : k);

type LabRow = { number: string; date: string; lines: string; total: number };
/** Lotus Diagnostic GST summary by month, SAC and rate (B2C: patients don't give a GSTIN). */
function lotusSummary(rows: LabRow[]) {
  const m = new Map<string, { month: string; sac: string; gstRate: number; invoices: Set<string>; taxable: number; cgst: number; sgst: number; total: number }>();
  for (const r of rows) {
    const { lines } = JSON.parse(r.lines) as { lines: LabLine[] };
    for (const l of lines) {
      const key = `${r.date.slice(0, 7)}|${l.sac}|${l.gstRate}`;
      const g = m.get(key) ?? { month: r.date.slice(0, 7), sac: l.sac, gstRate: l.gstRate, invoices: new Set(), taxable: 0, cgst: 0, sgst: 0, total: 0 };
      g.invoices.add(r.number);
      g.taxable = r2(g.taxable + l.taxable);
      g.cgst = r2(g.cgst + l.cgst);
      g.sgst = r2(g.sgst + l.sgst);
      g.total = r2(g.total + (l.net ?? l.taxable + l.cgst + l.sgst));
      m.set(key, g);
    }
  }
  return [...m.values()].sort((a, b) => a.month.localeCompare(b.month) || a.sac.localeCompare(b.sac) || a.gstRate - b.gstRate).map(({ invoices, ...g }) => ({ ...g, invoices: invoices.size, type: g.gstRate > 0 ? "B2CS (Table 7)" : "Exempt (Table 8)" }));
}

async function lotusRows(db: D1Database, from: string, to: string) {
  return (await db.prepare("SELECT number, date, lines, total FROM lab_invoices WHERE status = 'paid' AND date BETWEEN ? AND ? ORDER BY date, number").bind(from, to).all<LabRow>()).results;
}

/** Revenue from live (not cancelled) bills: by firm, department, doctor; discounts, cancellations, refunds; Lotus GST summary. */
reportRoutes.get("/business", requirePermission("reports.view"), async (c) => {
  const { from, to } = range(c, 30);
  const db = c.env.DB;
  const { results: bills } = await db
    .prepare(
      `SELECT b.id, b.number, b.date, b.items, b.subtotal, b.discount, b.discount_reason, b.total, u.name AS created_name, l.total AS lab_total,
              (SELECT name FROM users WHERE id = COALESCE(a.doctor_id, s.doctor_id, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1))) AS doctor_name
       FROM bills b JOIN appointments a ON a.id = b.appointment_id JOIN services s ON s.id = a.service_id LEFT JOIN users u ON u.id = b.created_by
       LEFT JOIN lab_invoices l ON l.bill_id = b.id AND l.status = 'paid'
       WHERE b.cancelled = 0 AND b.date BETWEEN ? AND ? ORDER BY b.created_at`,
    )
    .bind(from, to)
    .all<{ id: string; number: string; date: string; items: string; subtotal: number; discount: number; discount_reason: string | null; total: number; created_name: string | null; lab_total: number | null; doctor_name: string | null }>();
  const firms = { dsp: 0, lotus: 0, daksh: 0 };
  const depts = new Map<string, { n: number; amount: number }>();
  const doctors = new Map<string, { bills: number; total: number; clinic: number }>();
  const consults = new Map<string, { n: number; amount: number }>();
  const discounts = new Map<string, { n: number; amount: number; list: { number: string; amount: number; reason: string | null }[] }>();
  for (const b of bills) {
    const list = items(b);
    const s = firmSplit(list, b.discount);
    firms.dsp += s.clinic;
    firms.lotus += b.lab_total ?? s.lotus;
    firms.daksh += s.daksh;
    for (const i of list) {
      const k = deptOf(i);
      const d = depts.get(k) ?? { n: 0, amount: 0 };
      depts.set(k, { n: d.n + 1, amount: d.amount + i.amount });
      if (i.source === "consult") {
        const name = i.label.replace(/^Consultation · /, "");
        const x = consults.get(name) ?? { n: 0, amount: 0 };
        consults.set(name, { n: x.n + 1, amount: x.amount + i.amount });
      }
    }
    const doc = b.doctor_name ?? "No doctor";
    const d = doctors.get(doc) ?? { bills: 0, total: 0, clinic: 0 };
    doctors.set(doc, { bills: d.bills + 1, total: d.total + b.total, clinic: d.clinic + s.clinic });
    if (b.discount > 0) {
      const who = b.created_name ?? "Unknown";
      const x = discounts.get(who) ?? { n: 0, amount: 0, list: [] };
      x.n++;
      x.amount += b.discount;
      x.list.push({ number: b.number, amount: b.discount, reason: b.discount_reason });
      discounts.set(who, x);
    }
  }
  const { results: cancellations } = await db
    .prepare(
      `SELECT b.id, b.number, b.date, b.total, b.cancelled_reason, ${istDateSql("b.cancelled_at")} AS cancelled_date, u.name AS cancelled_name, p.name AS patient_name
       FROM bills b JOIN patients p ON p.id = b.patient_id LEFT JOIN users u ON u.id = b.cancelled_by
       WHERE b.cancelled = 1 AND COALESCE(${istDateSql("b.cancelled_at")}, b.date) BETWEEN ? AND ? ORDER BY b.cancelled_at`,
    )
    .bind(from, to)
    .all();
  const { results: refunds } = await db
    .prepare(`SELECT l.at, l.entity, l.entity_id, l.detail, u.name AS user_name FROM audit_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.action = 'refund' AND ${istDateSql("l.at")} BETWEEN ? AND ? ORDER BY l.at`)
    .bind(from, to)
    .all<{ detail: string | null }>();
  const total = bills.reduce((s, b) => s + b.total, 0);
  return c.json({
    from,
    to,
    revenue: { bills: bills.length, total, discount: bills.reduce((s, b) => s + b.discount, 0) },
    byFirm: [
      { firm: "dsp", name: "DSP Neuro Center", total: firms.dsp },
      { firm: "lotus", name: "Lotus Diagnostic", total: firms.lotus },
      { firm: "daksh", name: "Daksh Medical Store (checkout)", total: firms.daksh },
    ],
    byDepartment: [...depts.entries()].map(([k, v]) => ({ key: k, name: deptName(k), ...v })).sort((a, b) => b.amount - a.amount),
    byDoctor: [...doctors.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.total - a.total),
    referralFees: [...consults.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.amount - a.amount),
    discountsByUser: [...discounts.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.amount - a.amount),
    cancellations,
    refunds: refunds.map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null })),
    lotusGst: lotusSummary(await lotusRows(db, from, to)),
  });
});

/** Lotus Diagnostic B2C summary as CSV, for the GST return (GSTR-1). */
reportRoutes.get("/business/lotus.csv", requirePermission("reports.view"), async (c) => {
  const { from, to } = range(c, 30);
  const rows = lotusSummary(await lotusRows(c.env.DB, from, to));
  const lotus = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'lotus'").first<{ value: string }>();
  const l = lotus ? (JSON.parse(lotus.value) as { stateCode?: string; stateName?: string; gstin?: string }) : {};
  const pos = `${l.stateCode ?? "05"}-${l.stateName ?? "Uttarakhand"}`;
  const esc = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = [
    ["Month", "Type", "Place of supply", "SAC", "GST rate %", "Invoices", "Taxable value", "CGST", "SGST", "Total"].join(","),
    ...rows.map((r) => [r.month, r.type, pos, r.sac, r.gstRate, r.invoices, r.taxable.toFixed(2), r.cgst.toFixed(2), r.sgst.toFixed(2), r.total.toFixed(2)].map(esc).join(",")),
  ];
  c.header("Content-Type", "text/csv; charset=utf-8");
  c.header("Content-Disposition", `attachment; filename="lotus-gst-${from}-to-${to}${l.gstin ? `-${l.gstin}` : ""}.csv"`);
  return c.body(lines.join("\n") + "\n");
});

// ─── Day close (reception cash) ────────────────────────────────────────────

function canClose(c: Context<AppEnv>) {
  if (c.get("user").role !== "admin" && !can(c, "frontdesk.manage") && !can(c, "reports.view")) throw new ApiError(403, "You do not have access to this");
}

/** Cash reception should have: opening cash + cash taken on bills − cash of bills cancelled that day. */
async function expectedCash(db: D1Database, date: string, opening: number) {
  const day = await dayCollections(db, date);
  return { day, cashIn: day.gross.cash, cashOut: day.minus.cash, expected: opening + day.gross.cash - day.minus.cash };
}

reportRoutes.get("/day-close", async (c) => {
  canClose(c);
  const date = c.req.query("date") ?? istNow().date;
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const close = await c.env.DB.prepare("SELECT d.*, u.name AS closed_name FROM day_close d LEFT JOIN users u ON u.id = d.closed_by WHERE d.date = ? AND d.counter = 'reception'").bind(date).first<Record<string, any>>();
  const { cashIn, cashOut } = await expectedCash(c.env.DB, date, 0);
  return c.json({ date, counter: "reception", closed: Boolean(close), close: close ? { ...close, totals: JSON.parse(close.totals) } : null, cashIn, cashOut });
});

reportRoutes.post("/day-close", async (c) => {
  canClose(c);
  const me = c.get("user");
  const body = await readJson(
    c,
    z.object({
      date: z.string().refine(isDate, "date must be YYYY-MM-DD"),
      counter: z.literal("reception").default("reception"),
      openingCash: z.number().int().min(0).max(10_000_000).default(0),
      countedCash: z.number().min(0).max(10_000_000),
      note: z.string().trim().max(300).optional(),
    }),
  );
  if (body.date > istNow().date) throw new ApiError(422, "Can't close a day that hasn't come yet");
  const db = c.env.DB;
  const { day, cashIn, cashOut, expected } = await expectedCash(db, body.date, body.openingCash);
  const variance = r2(body.countedCash - expected);
  const totals = JSON.stringify({ gross: day.gross, cancelled: day.minus, net: day.net, cashIn, cashOut });
  const ts = nowIso();
  // Closing again replaces the earlier close; only the admin may do that.
  const insert = db
    .prepare(
      `INSERT INTO day_close (date, counter, opening_cash, expected_cash, counted_cash, variance, totals, note, closed_by, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ${me.role === "admin" ? "ON CONFLICT(date, counter) DO UPDATE SET opening_cash = excluded.opening_cash, expected_cash = excluded.expected_cash, counted_cash = excluded.counted_cash, variance = excluded.variance, totals = excluded.totals, note = excluded.note, closed_by = excluded.closed_by, closed_at = excluded.closed_at" : ""}`,
    )
    .bind(body.date, body.counter, body.openingCash, expected, body.countedCash, variance, totals, body.note ?? null, me.id, ts);
  try {
    await db.batch([insert, auditStmt(db, me.id, "day_close", "day_close", `${body.date}:${body.counter}`, { expected, counted: body.countedCash, variance })]);
  } catch (err) {
    if (/UNIQUE|PRIMARY KEY/i.test(String(err))) throw new ApiError(409, "This day is already closed. Ask the admin to close it again.");
    throw err;
  }
  return c.json({ ok: true, date: body.date, expected, counted: body.countedCash, variance }, 201);
});

/** Admin: reopen a closed day (e.g. a bill was missed). */
reportRoutes.delete("/day-close", async (c) => {
  const me = c.get("user");
  if (me.role !== "admin") throw new ApiError(403, "Only the admin can reopen a day");
  const date = c.req.query("date") ?? "";
  if (!isDate(date)) throw new ApiError(422, "date must be YYYY-MM-DD");
  const db = c.env.DB;
  const res = await db.batch([db.prepare("DELETE FROM day_close WHERE date = ? AND counter = 'reception'").bind(date), auditStmt(db, me.id, "day_reopen", "day_close", `${date}:reception`)]);
  if (!res[0]!.meta.changes) throw new ApiError(404, "This day is not closed");
  return c.json({ ok: true });
});
