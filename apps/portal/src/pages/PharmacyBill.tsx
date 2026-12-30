/** Printable pharmacy bill. ?print=1 opens the print dialog. The paper (A5 or thermal roll) is remembered on this device. */
import { GstInvoice, invoicePrintCss, type InvoiceLine, type InvoiceReturn, type InvoiceSale, type InvoiceStore } from "@dsp/ui";
import { Printer, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect } from "react";
import { Navigate, useParams } from "react-router";
import { PaperPicker, PrintError, usePaper } from "../components/PaperPicker";
import { Skeleton, useAsync } from "../components/ui";
import { get } from "../lib/api";
import { loginPath, useAuth } from "../lib/auth";

export default function PharmacyBill() {
  const { id = "" } = useParams();
  const { user, loading } = useAuth();
  const [paper, setPaper] = usePaper();
  const r = useAsync(() => (user ? get<{ sale: InvoiceSale; lines: InvoiceLine[]; returns: InvoiceReturn[]; store: InvoiceStore }>(`/pharmacy/sales/${id}`) : Promise.resolve(null)), [id, user?.id]);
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
        <button type="button" className="btn btn-ghost" onClick={() => get<{ waUrl: string }>(`/pharmacy/sales/${id}/share`).then((x) => window.open(x.waUrl, "_blank", "noopener"))}>
          <WhatsappLogo size={18} /> WhatsApp
        </button>
        <button type="button" className="btn btn-primary" onClick={() => print()}>
          <Printer size={18} /> Print
        </button>
      </div>
      <GstInvoice store={r.data.store} sale={r.data.sale} lines={r.data.lines} returns={r.data.returns} paper={paper} />
    </div>
  );
}
