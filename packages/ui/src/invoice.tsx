/**
 * GST tax invoice for the in-house pharmacy, as printed at the counter and
 * shown on the patient's WhatsApp link. A5-friendly, prints well in black.
 */
export type InvoiceStore = { storeName: string; address: string; phone: string; gstin: string; dlNos: string; stateCode: string; stateName: string; pharmacist: string; terms: string };
export type InvoiceLine = { id: string; name: string; hsn: string; batch: string; expiry: string; schedule: string; qty: number; mrp_unit: number; discount_pct: number; gst_rate: number; taxable: number; cgst: number; sgst: number; amount: number; returned_qty?: number };
export type InvoiceSale = {
  number: string;
  date: string;
  created_at: string;
  customer_name: string;
  customer_phone: string | null;
  doctor_name: string | null;
  taxable: number;
  cgst: number;
  sgst: number;
  discount: number;
  round_off: number;
  total: number;
  pay_mode: string;
  status: string;
  returned: number;
  created_name?: string | null;
};
export type InvoiceReturn = { number: string; total: number; created_at: string; reason: string | null };

const inr = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const exp = (e: string) => `${e.slice(5, 7)}/${e.slice(2, 4)}`;

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function words(n: number): string {
  if (n === 0) return "Zero";
  const two = (x: number) => (x < 20 ? ONES[x]! : `${TENS[Math.floor(x / 10)]}${x % 10 ? ` ${ONES[x % 10]}` : ""}`);
  const three = (x: number) => (x >= 100 ? `${ONES[Math.floor(x / 100)]} Hundred${x % 100 ? ` ${two(x % 100)}` : ""}` : two(x));
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7);
  const lakh = Math.floor((n % 1e7) / 1e5);
  const thousand = Math.floor((n % 1e5) / 1e3);
  const rest = n % 1e3;
  if (crore) parts.push(`${three(crore)} Crore`);
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (rest) parts.push(three(rest));
  return parts.join(" ");
}
/** ₹1,234 → "Rupees One Thousand Two Hundred Thirty Four Only" */
export const amountInWords = (n: number) => `Rupees ${words(Math.round(n))} Only`;

export function GstInvoice({ store, sale, lines, returns = [] }: { store: InvoiceStore; sale: InvoiceSale; lines: InvoiceLine[]; returns?: InvoiceReturn[] }) {
  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number }>();
  for (const l of lines) {
    const cur = byRate.get(l.gst_rate) ?? { taxable: 0, cgst: 0, sgst: 0 };
    byRate.set(l.gst_rate, { taxable: cur.taxable + l.taxable, cgst: cur.cgst + l.cgst, sgst: cur.sgst + l.sgst });
  }
  const time = new Date(sale.created_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
  const th = "border-b border-black px-1.5 py-1 text-left font-semibold";
  const td = "px-1.5 py-1 align-top";
  return (
    <article className="invoice relative mx-auto w-full max-w-[190mm] bg-white p-[5mm] text-[11px] leading-snug text-black ring-1 ring-black/10 print:ring-0">
      {sale.status === "cancelled" && (
        <span className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 border-4 border-red-600/40 px-4 text-5xl font-bold text-red-600/40">CANCELLED</span>
      )}
      <header className="flex items-start justify-between gap-4 border-b-2 border-black pb-2">
        <div>
          <p className="text-[18px] font-bold tracking-tight">{store.storeName}</p>
          <p>{store.address}</p>
          <p>Phone: +{String(store.phone).replace(/^\+/, "")}</p>
        </div>
        <div className="text-right">
          <p className="text-[14px] font-bold">TAX INVOICE</p>
          {store.gstin && <p>GSTIN: {store.gstin}</p>}
          {store.dlNos && <p>D.L. No.: {store.dlNos}</p>}
          <p>
            State: {store.stateName} ({store.stateCode})
          </p>
        </div>
      </header>
      <section className="grid grid-cols-2 gap-x-6 border-b border-black py-2">
        <div>
          <p>
            <b>Patient:</b> {sale.customer_name}
          </p>
          {sale.customer_phone && <p>Mobile: {sale.customer_phone}</p>}
          {sale.doctor_name && (
            <p>
              <b>Prescribed by:</b> {sale.doctor_name}
            </p>
          )}
        </div>
        <div className="text-right">
          <p>
            <b>Bill No.:</b> {sale.number}
          </p>
          <p>
            <b>Date:</b> {sale.date.split("-").reverse().join("-")} {time}
          </p>
          <p>Place of supply: {store.stateName}</p>
        </div>
      </section>
      <table className="mt-1 w-full border-collapse tabular-nums">
        <thead>
          <tr>
            <th className={th}>#</th>
            <th className={th}>Item</th>
            <th className={th}>HSN</th>
            <th className={th}>Batch</th>
            <th className={th}>Exp</th>
            <th className={`${th} text-right`}>Qty</th>
            <th className={`${th} text-right`}>MRP</th>
            <th className={`${th} text-right`}>Disc%</th>
            <th className={`${th} text-right`}>GST%</th>
            <th className={`${th} text-right`}>Taxable</th>
            <th className={`${th} text-right`}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={l.id} className="border-b border-black/20">
              <td className={td}>{i + 1}</td>
              <td className={td}>
                {l.name}
                {l.schedule ? <span className="ml-1 font-bold">[{l.schedule}]</span> : null}
                {l.returned_qty ? <span className="block text-[10px]">Returned {l.returned_qty}</span> : null}
              </td>
              <td className={td}>{l.hsn}</td>
              <td className={td}>{l.batch}</td>
              <td className={td}>{exp(l.expiry)}</td>
              <td className={`${td} text-right`}>{l.qty}</td>
              <td className={`${td} text-right`}>{inr(l.mrp_unit)}</td>
              <td className={`${td} text-right`}>{l.discount_pct ? l.discount_pct : ""}</td>
              <td className={`${td} text-right`}>{l.gst_rate}</td>
              <td className={`${td} text-right`}>{inr(l.taxable)}</td>
              <td className={`${td} text-right`}>{inr(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="mt-2 grid grid-cols-[1fr_auto] gap-6">
        <div>
          <table className="tabular-nums">
            <thead>
              <tr>
                <th className="pr-3 text-left font-semibold">GST%</th>
                <th className="pr-3 text-right font-semibold">Taxable</th>
                <th className="pr-3 text-right font-semibold">CGST</th>
                <th className="text-right font-semibold">SGST</th>
              </tr>
            </thead>
            <tbody>
              {[...byRate.entries()].map(([rate, v]) => (
                <tr key={rate}>
                  <td className="pr-3">{rate}%</td>
                  <td className="pr-3 text-right">{inr(v.taxable)}</td>
                  <td className="pr-3 text-right">
                    {inr(v.cgst)} ({rate / 2}%)
                  </td>
                  <td className="text-right">
                    {inr(v.sgst)} ({rate / 2}%)
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 font-semibold">{amountInWords(sale.total)}</p>
          <p className="mt-1">Paid: {sale.pay_mode === "checkout" ? "with the clinic bill" : sale.pay_mode.toUpperCase()}</p>
        </div>
        <dl className="min-w-[48mm] tabular-nums">
          {[
            ["Taxable value", sale.taxable],
            ["CGST", sale.cgst],
            ["SGST", sale.sgst],
            ...(sale.discount ? [["Discount (incl.)", sale.discount] as const] : []),
            ["Round off", sale.round_off],
          ].map(([k, v]) => (
            <div key={k as string} className="flex justify-between gap-4">
              <dt>{k}</dt>
              <dd>{inr(v as number)}</dd>
            </div>
          ))}
          <div className="mt-1 flex justify-between gap-4 border-t-2 border-black pt-1 text-[14px] font-bold">
            <dt>Total</dt>
            <dd>₹{inr(sale.total)}</dd>
          </div>
          {returns.map((r) => (
            <div key={r.number} className="flex justify-between gap-4 text-[10px]">
              <dt>Credit note {r.number}</dt>
              <dd>−{inr(r.total)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <footer className="mt-4 flex items-end justify-between gap-6 border-t border-black pt-2 text-[10px]">
        <p className="max-w-[60%]">{store.terms}</p>
        <div className="text-right">
          <p className="mb-6">For {store.storeName}</p>
          <p>{store.pharmacist ? `${store.pharmacist} (Pharmacist)` : "Pharmacist"}</p>
          {sale.created_name && <p>Billed by {sale.created_name}</p>}
        </div>
      </footer>
    </article>
  );
}

export const INVOICE_PRINT_CSS = `
@page { size: A5 landscape; margin: 6mm }
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden; }
  .invoice, .invoice * { visibility: visible; }
  .invoice { position: absolute; inset: 0; max-width: none !important; box-shadow: none !important; }
  .no-print { display: none !important; }
}`;
