import { displayMobile, formatDateLong } from "@dsp/shared";
import { Printer } from "@phosphor-icons/react";
import { useEffect } from "react";
import { Navigate, useParams } from "react-router";
import { Skeleton, useAsync } from "../components/ui";
import { get } from "../lib/api";
import { useAuth } from "../lib/auth";

type Line = { label: string; amount: number; source?: string };
type Firms = {
  clinic: { items: Line[]; gross: number; discount: number; total: number };
  lotus: { id: string | null; number: string | null; status: string | null; items: Line[]; gross: number; discount: number; total: number } | null;
  daksh: { bills: { label: string; number: string | null; saleId: string | null; amount: number }[]; total: number } | null;
};
type Bill = {
  id: string;
  number: string;
  date: string;
  items: Line[];
  subtotal: number;
  discount: number;
  total: number;
  cash: number;
  upi: number;
  card: number;
  online?: number;
  cancelled: boolean;
  cancelled_reason: string | null;
  cancelled_at?: string | null;
  discount_reason?: string | null;
  created_at: string;
  patient_name: string;
  patient_uid: string;
  patient_phone: string;
  patient_age: number | null;
  patient_gender: string | null;
  created_name: string | null;
  token: string;
  pay_ref?: string | null;
};

const rupee = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** A5 receipt in the clinic's letterhead style. Opens the print dialog when ?print=1. */
export default function Receipt() {
  const { id = "" } = useParams();
  const { user, loading } = useAuth();
  const r = useAsync(() => get<{ bill: Bill; clinic: Record<string, any>; labInvoice: { id: string; number: string; total: number; status: string } | null; firms?: Firms }>(`/bills/${id}`), [id]);
  useEffect(() => {
    if (r.data && new URLSearchParams(location.search).get("print")) setTimeout(() => print(), 400);
  }, [r.data]);
  if (!loading && !user) return <Navigate to="/login" replace />;
  if (!r.data) return <Skeleton className="m-6 h-96" />;
  const { bill: b, clinic } = r.data;
  // Older responses without the split: everything shows as the clinic's.
  const firms: Firms = r.data.firms ?? { clinic: { items: b.items, gross: b.subtotal, discount: b.discount, total: b.total }, lotus: null, daksh: null };
  const onBehalf = Boolean(firms.lotus || firms.daksh);
  const time = new Date(b.created_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
  const paidBy = [b.online && `Paid online ${rupee(b.online)}`, b.cash && `Cash ${rupee(b.cash)}`, b.upi && `UPI ${rupee(b.upi)}`, b.card && `Card ${rupee(b.card)}`].filter(Boolean).join(" · ");

  return (
    <div className="min-h-dvh bg-paper-2 py-8 print:bg-white print:py-0">
      <style>{`@page { size: A5; margin: 10mm } @media print { .no-print { display: none !important } }`}</style>
      <div className="no-print mx-auto mb-4 flex max-w-[148mm] justify-end gap-2 px-4">
        {r.data.labInvoice && (
          <a href={`/lab-invoice/${r.data.labInvoice.id}`} className="btn btn-ghost">
            Lotus Diagnostic bill {r.data.labInvoice.number}
          </a>
        )}
        {firms.daksh?.bills
          .filter((d) => d.saleId)
          .map((d) => (
            <a key={d.saleId} href={`/pharmacy/bill/${d.saleId}`} className="btn btn-ghost">
              Daksh bill {d.number}
            </a>
          ))}
        <button type="button" className="btn btn-primary" onClick={() => print()}>
          <Printer size={18} /> Print
        </button>
      </div>
      <article className="relative mx-auto max-w-[148mm] bg-white p-8 text-ink shadow-xl print:max-w-none print:p-0 print:shadow-none">
        {b.cancelled && <p className="absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 rounded-xl border-4 border-ember px-6 py-2 text-4xl font-bold text-ember opacity-70">CANCELLED</p>}
        <header className="flex items-start justify-between gap-4 border-b-2 border-ink pb-4">
          <div>
            <p className="display text-2xl">{clinic.nameEn}</p>
            <p className="text-sm">{clinic.nameHi}</p>
            <p className="mt-1 max-w-[70mm] text-xs text-muted">{clinic.addressEn}</p>
            <p className="num mt-1 text-xs">Phone {displayMobile(clinic.appointmentPhone)}</p>
          </div>
          <img src="/icon.svg" alt="" className="size-12 rounded-xl" />
        </header>
        <div className="mt-4 flex justify-between gap-4 text-sm">
          <div>
            <p className="text-xs text-muted">Patient</p>
            <p className="font-semibold">{b.patient_name}</p>
            <p className="num text-xs text-muted">
              {b.patient_uid} · {[b.patient_age ? `${b.patient_age}y` : null, b.patient_gender].filter(Boolean).join(" · ")} · Token {b.token}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs text-muted">Receipt</p>
            <p className="num font-semibold">{b.number}</p>
            <p className="num text-xs text-muted">
              {formatDateLong(b.date, "en")} · {time}
            </p>
          </div>
        </div>
        <p className="mt-5 text-xs font-semibold tracking-wide text-muted uppercase">{clinic.nameEn}</p>
        <table className="num mt-1 w-full text-sm">
          <thead>
            <tr className="border-b border-rule text-left text-xs text-muted">
              <th className="py-1.5 font-semibold">#</th>
              <th className="py-1.5 font-semibold">Item</th>
              <th className="py-1.5 text-right font-semibold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {firms.clinic.items.map((it, i) => (
              <tr key={i} className="border-b border-rule/60">
                <td className="py-2 pr-2 text-muted">{i + 1}</td>
                <td className="py-2">{it.label}</td>
                <td className="py-2 text-right">{rupee(it.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="num mt-2 ml-auto w-64 space-y-1 text-sm">
          {firms.clinic.discount > 0 && (
            <>
              <p className="flex justify-between">
                <span>Subtotal</span>
                <span>{rupee(firms.clinic.gross)}</span>
              </p>
              <p className="flex justify-between">
                <span>Discount</span>
                <span>− {rupee(firms.clinic.discount)}</span>
              </p>
            </>
          )}
          <p className="flex justify-between font-semibold">
            <span>{onBehalf ? `${clinic.nameEn}` : "Total"}</span>
            <span>{rupee(firms.clinic.total)}</span>
          </p>
        </div>

        {onBehalf && (
          <section className="mt-4">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Collected on behalf of</p>
            <table className="num mt-1 w-full text-sm">
              <tbody>
                {firms.lotus && (
                  <tr className="border-b border-rule/60 align-top">
                    <td className="py-2">
                      <b>Lotus Diagnostic</b> {firms.lotus.number ? <>bill {firms.lotus.number}</> : null}
                      <span className="block text-xs text-muted">
                        {firms.lotus.items.map((i) => i.label).join(", ")}
                        {firms.lotus.discount > 0 ? ` · after discount ${rupee(firms.lotus.discount)}` : ""}
                      </span>
                    </td>
                    <td className="py-2 text-right">{rupee(firms.lotus.total)}</td>
                  </tr>
                )}
                {firms.daksh?.bills.map((d, i) => (
                  <tr key={i} className="border-b border-rule/60">
                    <td className="py-2">
                      <b>Daksh Medical Store</b> {d.number ? <>bill {d.number}</> : <span className="text-muted">medicines</span>}
                    </td>
                    <td className="py-2 text-right">{rupee(d.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <div className="num mt-3 ml-auto w-64 space-y-1 text-sm">
          {b.discount > 0 && onBehalf && (
            <p className="flex justify-between text-xs text-muted">
              <span>Total discount{b.discount_reason ? ` (${b.discount_reason})` : ""}</span>
              <span>− {rupee(b.discount)}</span>
            </p>
          )}
          <p className="flex justify-between border-t-2 border-ink pt-1.5 text-lg font-bold">
            <span>Total paid</span>
            <span>{rupee(b.total)}</span>
          </p>
          <p className="text-right text-xs text-muted">
            {paidBy}
            {b.pay_ref ? ` · ${b.pay_ref}` : ""}
          </p>
        </div>
        {onBehalf && <p className="mt-3 text-xs text-muted">Lotus Diagnostic and Daksh Medical Store issue their own bills (numbers above). The money for them was received at DSP Neuro Center reception.</p>}
        {b.cancelled && b.cancelled_reason && (
          <p className="mt-4 text-sm text-ember-deep">
            Cancelled{b.cancelled_at ? ` on ${new Date(b.cancelled_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}` : ""}: {b.cancelled_reason}
          </p>
        )}
        <footer className="mt-10 flex items-end justify-between text-xs text-muted">
          <span>Received by {b.created_name ?? "reception"}</span>
          <span>Thank you · Get well soon</span>
        </footer>
      </article>
    </div>
  );
}
