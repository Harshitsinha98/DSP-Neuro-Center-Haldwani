/**
 * Lotus Diagnostic invoice: the tests of a visit (lab, X-ray, CT, MRI,
 * ultrasound, NCV/EMG/EEG/ECG) on their own GST document, made together with
 * the visit bill at reception.
 *
 * Amounts are what the patient pays (GST included). Diagnostic healthcare
 * services are usually GST-exempt, so the default rate is 0% and the document
 * prints as a "Bill of Supply"; if a test has a GST rate it prints as a
 * "Tax Invoice" with CGST/SGST split.
 */
import { randomToken } from "../lib/crypto";
import { nowIso } from "../lib/db";
import { nextNumber, r2 } from "./pharmacy";

export type LabSettings = { name: string; tagline: string; address: string; phone: string; phone2: string; gstin: string; stateCode: string; stateName: string; terms: string };
export type LabLine = { name: string; sac: string; gstRate: number; amount: number; taxable: number; cgst: number; sgst: number };
type BillItem = { label: string; amount: number; source?: string; testId?: string };

/** Bill lines that belong on the Lotus Diagnostic invoice. */
export const isLabItem = (i: BillItem) => i.source === "test" || i.source === "lab";

export async function labSettings(db: D1Database): Promise<LabSettings> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'lotus'").first<{ value: string }>();
  return JSON.parse(r?.value ?? "{}");
}

/**
 * Statements that create the invoice. The visit discount is shared between
 * the clinic part and the tests in proportion to their amounts.
 */
export async function labInvoiceStmts(
  db: D1Database,
  bill: { id: string; appointmentId: string; patientId: string; date: string; items: BillItem[]; subtotal: number; discount: number; doctorName: string | null; userId: string },
) {
  const lab = bill.items.filter((i) => isLabItem(i) && i.amount > 0);
  if (!lab.length) return { stmts: [] as D1PreparedStatement[], number: null as string | null, id: null as string | null };
  const ids = lab.map((i) => i.testId).filter((x): x is string => Boolean(x));
  const meta = new Map<string, { sac: string; gst_rate: number }>();
  if (ids.length) {
    const { results } = await db.prepare(`SELECT id, sac, gst_rate FROM lab_tests WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ id: string; sac: string; gst_rate: number }>();
    for (const r of results) meta.set(r.id, r);
  }
  const labSubtotal = lab.reduce((s, i) => s + i.amount, 0);
  const labDiscount = bill.subtotal ? Math.round((bill.discount * labSubtotal) / bill.subtotal) : 0;
  const factor = labSubtotal ? (labSubtotal - labDiscount) / labSubtotal : 1;
  const lines: LabLine[] = lab.map((i) => {
    const m = i.testId ? meta.get(i.testId) : undefined;
    const gstRate = m?.gst_rate ?? 0;
    // Line amount is the price; tax is worked out on the price after the shared discount.
    const net = r2(i.amount * factor);
    const taxable = r2(net / (1 + gstRate / 100));
    const tax = r2(net - taxable);
    const cgst = r2(tax / 2);
    return { name: i.label, sac: m?.sac ?? "9993", gstRate, amount: i.amount, taxable, cgst, sgst: r2(tax - cgst) };
  });
  const sum = (k: "taxable" | "cgst" | "sgst") => r2(lines.reduce((s, l) => s + l[k], 0));
  const total = labSubtotal - labDiscount;
  const id = `lab_${randomToken(9)}`;
  const number = await nextNumber(db, "LD");
  const stmt = db
    .prepare(
      `INSERT INTO lab_invoices (id, number, bill_id, appointment_id, patient_id, date, lines, taxable, cgst, sgst, total, doctor_name, share_token, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, number, bill.id, bill.appointmentId, bill.patientId, bill.date, JSON.stringify({ lines, discount: labDiscount, gross: labSubtotal }), sum("taxable"), sum("cgst"), sum("sgst"), total, bill.doctorName, randomToken(18), bill.userId, nowIso());
  return { stmts: [stmt], number, id };
}

export async function loadLabInvoice(db: D1Database, id: string) {
  const inv = await db
    .prepare(
      `SELECT l.*, p.name AS patient_name, p.uid AS patient_uid, p.phone AS patient_phone, p.age AS patient_age, p.gender AS patient_gender, u.name AS created_name, b.number AS bill_number,
              b.cash, b.upi, b.card, b.online, b.pay_ref
       FROM lab_invoices l JOIN patients p ON p.id = l.patient_id JOIN bills b ON b.id = l.bill_id LEFT JOIN users u ON u.id = l.created_by WHERE l.id = ?`,
    )
    .bind(id)
    .first<Record<string, any>>();
  if (!inv) return null;
  const body = JSON.parse(inv.lines) as { lines: LabLine[]; discount: number; gross: number };
  const invoice: Record<string, any> = { ...inv, lines: body.lines, discount: body.discount, gross: body.gross };
  return { invoice, store: await labSettings(db) };
}
