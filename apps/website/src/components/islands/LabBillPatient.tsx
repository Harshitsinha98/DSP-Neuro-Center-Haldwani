/** Patient's copy of the Lotus Diagnostic bill for tests (link sent on WhatsApp). */
import { INVOICE_PRINT_CSS, LabInvoice, type LabInvoiceData, type LabStore } from "@dsp/ui";
import { useCallback, useEffect, useState } from "react";
import { friendlyError, publicRequest, type FriendlyError } from "../../lib/api";
import LinkError from "./LinkError";

type Data = { invoice: LabInvoiceData; store: LabStore };
const COPY = {
  hi: { loading: "बिल खुल रहा है…", notFound: "यह बिल नहीं मिला। WhatsApp वाला पूरा लिंक खोलें।", print: "प्रिंट / PDF सेव करें" },
  en: { loading: "Opening your bill…", notFound: "We couldn't find this bill. Open the full link from WhatsApp.", print: "Print / save as PDF" },
} as const;

export default function LabBillPatient({ lang }: { lang: "hi" | "en" }) {
  const c = COPY[lang];
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState<FriendlyError | "missing" | null>(null);
  const load = useCallback(() => {
    const p = new URLSearchParams(location.search);
    const id = p.get("id") ?? "";
    const t = p.get("t") ?? "";
    if (!id || !t) return setError("missing");
    setError(null);
    publicRequest<Data>(`/lab-bills/${encodeURIComponent(id)}?t=${encodeURIComponent(t)}`)
      .then(setD)
      .catch((err) => setError(friendlyError(err, lang)));
  }, [lang]);
  useEffect(load, [load]);
  if (error) return <LinkError lang={lang} error={error} notFound={c.notFound} onRetry={load} />;
  if (!d) return <p className="text-muted">{c.loading}</p>;
  return (
    <div>
      <style>{INVOICE_PRINT_CSS}</style>
      <div className="no-print mb-4 flex justify-end">
        <button type="button" className="btn btn-primary !min-h-11" onClick={() => print()}>
          {c.print}
        </button>
      </div>
      {/* Four columns fit a phone, so no side-scrolling (unlike the pharmacy bill). */}
      <div className="-mx-3 sm:mx-0">
        <LabInvoice store={d.store} invoice={d.invoice} />
      </div>
    </div>
  );
}
