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
/** amount = price of the test; net = what the patient paid for it after the shared discount. */
export type LabLine = { name: string; sac: string; gstRate: number; amount: number; net: number; taxable: number; cgst: number; sgst: number };
type BillItem = { label: string; amount: number; source?: string; testId?: string };

/** Bill lines that belong on the Lotus Diagnostic invoice. */
export const isLabItem = (i: BillItem) => i.source === "test" || i.source === "lab";
/** Bill lines that are Daksh Medical Store's medicines (checkout pharmacy sales). */
export const isPharmacyItem = (i: BillItem) => i.source === "pharmacy";

/**
 * How one visit bill splits between the three firms. Medicines are never
 * discounted here (the pharmacy has its own discount on the PH bill), so the
 * bill discount is shared only between the clinic (DSP) and Lotus Diagnostic,
 * in proportion to their amounts. The same rounding is used for the Lotus
 * invoice, so the receipt and the invoice always agree.
 */
export function firmSplit(items: BillItem[], discount: number) {
  const sum = (f: (i: BillItem) => boolean) => items.filter(f).reduce((s, i) => s + i.amount, 0);
  const lotusGross = sum(isLabItem);
  const daksh = sum(isPharmacyItem);
  const clinicGross = sum((i) => !isLabItem(i) && !isPharmacyItem(i));
  const base = lotusGross + clinicGross;
  const lotusDiscount = base ? Math.round((discount * lotusGross) / base) : 0;
  const clinicDiscount = discount - lotusDiscount;
  return { clinicGross, clinicDiscount, clinic: clinicGross - clinicDiscount, lotusGross, lotusDiscount, lotus: lotusGross - lotusDiscount, daksh, discountBase: base };
}

export async function labSettings(db: D1Database): Promise<LabSettings> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'lotus'").first<{ value: string }>();
  return JSON.parse(r?.value ?? "{}");
}

/**
 * Statements that create the invoice. Call only after every check on the
 * bill has passed: the LD number is taken here, and a number taken but not
 * used leaves a gap in the GST series.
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
  const split = firmSplit(bill.items, bill.discount);
  const labSubtotal = split.lotusGross;
  const labDiscount = split.lotusDiscount;
  const total = labSubtotal - labDiscount;
  const factor = labSubtotal ? total / labSubtotal : 1;
  // Each line's net is rounded to paise; the last line takes the remainder so
  // the lines add up to the invoice total exactly.
  let given = 0;
  const lines: LabLine[] = lab.map((i, n) => {
    const m = i.testId ? meta.get(i.testId) : undefined;
    const gstRate = m?.gst_rate ?? 0;
    const net = n === lab.length - 1 ? r2(total - given) : r2(i.amount * factor);
    given = r2(given + net);
    // Tax is worked out on the price after the shared discount.
    const taxable = r2(net / (1 + gstRate / 100));
    const tax = r2(net - taxable);
    const cgst = r2(tax / 2);
    return { name: i.label, sac: m?.sac ?? "9993", gstRate, amount: i.amount, net, taxable, cgst, sgst: r2(tax - cgst) };
  });
  const sum = (k: "taxable" | "cgst" | "sgst") => r2(lines.reduce((s, l) => s + l[k], 0));
  // "Referred by": the outside doctor who sent a tests-only patient, else the visit's doctor.
  const appt = await db.prepare("SELECT referred_by FROM appointments WHERE id = ?").bind(bill.appointmentId).first<{ referred_by: string | null }>();
  const referredBy = appt?.referred_by?.trim() || bill.doctorName;
  const id = `lab_${randomToken(9)}`;
  const number = await nextNumber(db, "LD");
  const stmt = db
    .prepare(
      `INSERT INTO lab_invoices (id, number, bill_id, appointment_id, patient_id, date, lines, taxable, cgst, sgst, total, doctor_name, share_token, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, number, bill.id, bill.appointmentId, bill.patientId, bill.date, JSON.stringify({ lines, discount: labDiscount, gross: labSubtotal }), sum("taxable"), sum("cgst"), sum("sgst"), total, referredBy, randomToken(18), bill.userId, nowIso());
  return { stmts: [stmt], number, id };
}

export async function loadLabInvoice(db: D1Database, id: string) {
  // Only the Lotus amount is shown as paid: the payment modes of the whole visit
  // bill (which also carries clinic and pharmacy money) don't belong on it.
  const inv = await db
    .prepare(
      `SELECT l.*, p.name AS patient_name, p.uid AS patient_uid, p.phone AS patient_phone, p.age AS patient_age, p.gender AS patient_gender, u.name AS created_name, b.number AS bill_number
       FROM lab_invoices l JOIN patients p ON p.id = l.patient_id JOIN bills b ON b.id = l.bill_id LEFT JOIN users u ON u.id = l.created_by WHERE l.id = ?`,
    )
    .bind(id)
    .first<Record<string, any>>();
  if (!inv) return null;
  const body = JSON.parse(inv.lines) as { lines: LabLine[]; discount: number; gross: number };
  const invoice: Record<string, any> = { ...inv, lines: body.lines, discount: body.discount, gross: body.gross };
  return { invoice, store: await labSettings(db) };
}
