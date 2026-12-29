/** Patient's copy of a pharmacy GST bill (link sent on WhatsApp). */
import { GstInvoice, INVOICE_PRINT_CSS, type InvoiceLine, type InvoiceReturn, type InvoiceSale, type InvoiceStore } from "@dsp/ui";
import { useEffect, useState } from "react";

type Data = { sale: InvoiceSale; lines: InvoiceLine[]; returns: InvoiceReturn[]; store: InvoiceStore };
const COPY = {
  hi: { loading: "बिल खुल रहा है…", notFound: "यह बिल नहीं मिला। WhatsApp वाला पूरा लिंक खोलें।", print: "प्रिंट / PDF सेव करें" },
  en: { loading: "Opening your bill…", notFound: "We couldn't find this bill. Open the full link from WhatsApp.", print: "Print / save as PDF" },
} as const;

export default function BillPatient({ lang }: { lang: "hi" | "en" }) {
  const c = COPY[lang];
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    fetch(`/api/public/pharmacy/bills/${encodeURIComponent(p.get("id") ?? "")}?t=${encodeURIComponent(p.get("t") ?? "")}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setD)
      .catch(() => setError(true));
  }, []);
  if (error) return <p className="rounded-2xl bg-card p-6 text-ink-2 ring-1 ring-rule">{c.notFound}</p>;
  if (!d) return <p className="text-muted">{c.loading}</p>;
  return (
    <div>
      <style>{INVOICE_PRINT_CSS}</style>
      <div className="no-print mb-4 flex justify-end">
        <button type="button" className="btn btn-primary !min-h-11" onClick={() => print()}>
          {c.print}
        </button>
      </div>
      <div className="-mx-2 overflow-x-auto sm:mx-0">
        <div className="min-w-[40rem]">
          <GstInvoice store={d.store} sale={d.sale} lines={d.lines} returns={d.returns} />
        </div>
      </div>
    </div>
  );
}
