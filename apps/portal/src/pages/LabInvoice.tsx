/** Printable Lotus Diagnostic bill for a visit's tests. ?print=1 opens the print dialog. Paper (A5 or thermal roll) as on the pharmacy bill. */
import { invoicePrintCss, LabInvoice, type LabInvoiceData, type LabStore } from "@dsp/ui";
import { Printer, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect } from "react";
import { Navigate, useParams } from "react-router";
import { PaperPicker, PrintError, usePaper } from "../components/PaperPicker";
import { Skeleton, useAsync } from "../components/ui";
import { get } from "../lib/api";
import { loginPath, useAuth } from "../lib/auth";

export default function LabInvoicePage() {
  const { id = "" } = useParams();
  const { user, loading } = useAuth();
  const [paper, setPaper] = usePaper();
  const r = useAsync(() => (user ? get<{ invoice: LabInvoiceData; store: LabStore }>(`/lab-invoices/${id}`) : Promise.resolve(null)), [id, user?.id]);
  useEffect(() => {
    if (r.data && new URLSearchParams(location.search).get("print")) setTimeout(() => print(), 400);
  }, [r.data]);
  if (!loading && !user) return <Navigate to={loginPath()} replace />;
  if (r.error) return <PrintError message={r.error} onRetry={r.reload} />;
  if (!r.data) return <Skeleton className="m-6 h-96" />;
  return (
    <div className="min-h-dvh bg-paper-2 px-3 py-6 print:bg-white print:p-0">
      <style>{invoicePrintCss(paper)}</style>
      <div className="no-print mx-auto mb-4 flex max-w-[190mm] flex-wrap items-center justify-end gap-2">
        <PaperPicker paper={paper} onChange={setPaper} className="mr-auto" />
        <button type="button" className="btn btn-ghost" onClick={() => get<{ waUrl: string }>(`/lab-invoices/${id}/share`).then((x) => window.open(x.waUrl, "_blank", "noopener"))}>
          <WhatsappLogo size={18} /> WhatsApp
        </button>
        <button type="button" className="btn btn-primary" onClick={() => print()}>
          <Printer size={18} /> Print
        </button>
      </div>
      <LabInvoice store={r.data.store} invoice={r.data.invoice} paper={paper} />
    </div>
  );
}
