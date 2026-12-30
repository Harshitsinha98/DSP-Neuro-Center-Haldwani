/**
 * One prescription on its own page, sized for A4 (a long one flows onto a
 * second page). `?print=1` opens the print dialog straight away (reception's
 * one-click print); `&job=` marks that print job done once the dialog has run,
 * so a blocked or failed print window leaves the job on reception's list.
 */
import { RX_PRINT_CSS, RxPaper, type RxDoc } from "@dsp/ui";
import { ArrowLeft, Printer } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { PrintError } from "../components/PaperPicker";
import { useAsync } from "../components/ui";
import { loginPath, useAuth } from "../lib/auth";
import { get, post } from "../lib/api";

export default function RxView() {
  const { id } = useParams();
  const [qs] = useSearchParams();
  const { user, loading } = useAuth();
  const rx = useAsync(() => (user ? get<{ rx: RxDoc & { patient: { name: string } } }>(`/prescriptions/${id}`) : Promise.resolve(null)), [id, user?.id]);
  const printed = useRef(false);
  const navigate = useNavigate();

  useEffect(() => {
    if (!rx.data || printed.current || qs.get("print") !== "1") return;
    printed.current = true;
    const job = qs.get("job");
    const done = () => {
      if (job) post(`/print-jobs/${job}/done`).catch(() => {});
    };
    addEventListener("afterprint", done, { once: true });
    // Let fonts settle so the Hindi lines print correctly.
    document.fonts.ready.then(() => setTimeout(() => print(), 250));
  }, [rx.data, qs]);

  useEffect(() => {
    if (rx.data) document.title = `${rx.data.rx.number ?? "Prescription"} · ${rx.data.rx.patient.name}`;
  }, [rx.data]);

  if (!loading && !user) return <Navigate to={loginPath()} replace />;
  if (rx.error) return <PrintError message={rx.error} onRetry={rx.reload} />;

  return (
    <div className="min-h-dvh bg-paper-2 px-3 py-6 print:p-0">
      <style>{RX_PRINT_CSS}</style>
      <div className="no-print mx-auto mb-4 flex max-w-[210mm] items-center justify-between gap-3">
        <button type="button" onClick={() => (history.length > 1 ? history.back() : navigate("/"))} className="btn btn-ghost btn-sm">
          <ArrowLeft size={15} /> Back
        </button>
        {user && ["admin", "doctor"].includes(user.role) && rx.data && (
          <button type="button" className="btn btn-ghost" onClick={() => navigate(`/rx/${id}/edit`)}>
            Edit
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={() => print()} disabled={!rx.data}>
          <Printer size={18} /> Print
        </button>
      </div>
      <div className="rx-print">{rx.data ? <RxPaper doc={rx.data.rx} /> : <div className="mx-auto aspect-[210/297] max-w-[210mm] animate-pulse bg-white" />}</div>
    </div>
  );
}
