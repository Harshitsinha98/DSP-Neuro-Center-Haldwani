import { DEPARTMENTS, addDays, displayMobile, formatDateLong, istNow } from "@dsp/shared";
import { DownloadSimple } from "@phosphor-icons/react";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Empty, PageHead, Sheet, Skeleton, useAsync, useDialog, useToast } from "../components/ui";
import { del, get, post } from "../lib/api";
import { useAuth } from "../lib/auth";

type Summary = {
  byDay: { date: string; status: string; n: number }[];
  byService: { name_en: string; fee: number | null; n: number; completed: number; paid_visits: number }[];
  bySource: { source: string; n: number }[];
  newPatients: number;
  followupsNextWeek: { followup_date: string; id: string; uid: string; name: string; phone: string }[];
  charges: { department: string; n: number; total: number }[];
  revenue?: { bills: number; total: number };
};

type Tab = "collections" | "settlement" | "upi" | "unbilled" | "documents" | "business" | "summary" | "audit";
const TABS: [Tab, string][] = [
  ["collections", "Day collections"],
  ["settlement", "Firm settlement"],
  ["upi", "UPI / card check"],
  ["unbilled", "Unbilled visits"],
  ["documents", "Documents"],
  ["business", "Business"],
];

/** ₹1,234 or ₹1,234.50 (pharmacy and Lotus GST figures have paise). */
const rupee = (n: number) => `₹${Number.isInteger(n) ? n.toLocaleString("en-IN") : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }) : "");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "");
const FIRM_NAME: Record<string, string> = { dsp: "DSP Neuro Center", lotus: "Lotus Diagnostic", daksh: "Daksh Medical Store" };

export default function Reports() {
  const { can } = useAuth();
  const today = istNow().date;
  const [range, setRange] = useState(30);
  const from = addDays(today, -(range - 1));
  const [tab, setTab] = useState<Tab>("collections");
  const s = useAsync(() => (tab === "summary" ? get<Summary>(`/reports/summary?from=${from}&to=${today}`) : Promise.resolve(null)), [from, today, tab]);

  const days = useMemo(() => {
    const m = new Map<string, { total: number; done: number; noShow: number }>();
    for (let i = 0; i < range; i++) m.set(addDays(from, i), { total: 0, done: 0, noShow: 0 });
    for (const r of s.data?.byDay ?? []) {
      const d = m.get(r.date);
      if (!d || r.status === "cancelled") continue;
      d.total += r.n;
      if (r.status === "completed") d.done += r.n;
      if (r.status === "no_show") d.noShow += r.n;
    }
    return [...m.entries()];
  }, [s.data, from, range]);
  const max = Math.max(1, ...days.map(([, d]) => d.total));
  const totals = days.reduce((a, [, d]) => ({ total: a.total + d.total, done: a.done + d.done, noShow: a.noShow + d.noShow }), { total: 0, done: 0, noShow: 0 });
  // Money actually billed (live bills), not an estimate from fees.
  const revenue = s.data?.revenue?.total ?? 0;

  return (
    <>
      <PageHead
        title="Reports"
        actions={
          <div className="flex flex-wrap gap-1.5 print:hidden">
            {TABS.map(([k, label]) => (
              <button key={k} type="button" className={`btn btn-sm ${tab === k ? "btn-primary" : "btn-ghost"}`} onClick={() => setTab(k)}>
                {label}
              </button>
            ))}
            {can("audit.view") && (
              <button type="button" className={`btn btn-sm ${tab === "audit" ? "btn-primary" : "btn-ghost"}`} onClick={() => setTab("audit")}>
                Audit log
              </button>
            )}
            {[7, 30, 90].map((n) => (
              <button key={n} type="button" className={`btn btn-sm ${range === n && tab === "summary" ? "btn-primary" : "btn-ghost"}`} onClick={() => { setRange(n); setTab("summary"); }}>
                {n} days
              </button>
            ))}
          </div>
        }
      />
      {tab === "collections" ? (
        <Collections />
      ) : tab === "settlement" ? (
        <Settlement />
      ) : tab === "upi" ? (
        <Reconciliation />
      ) : tab === "unbilled" ? (
        <Unbilled />
      ) : tab === "documents" ? (
        <Documents />
      ) : tab === "business" ? (
        <Business />
      ) : tab === "audit" ? (
        <Audit />
      ) : !s.data ? (
        <Skeleton className="h-80" />
      ) : (
        <div className="space-y-6">
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ["Bookings", totals.total],
              ["Completed", totals.done],
              ["No-shows", totals.noShow],
              ["New patients", s.data.newPatients],
              ["Billed", revenue ? `₹${revenue.toLocaleString("en-IN")}` : "—"],
            ].map(([k, v]) => (
              <div key={k} className="card px-4 py-3">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="num mt-0.5 text-2xl font-semibold">{v}</dd>
              </div>
            ))}
          </dl>

          <section className="card p-5">
            <p className="font-semibold">Bookings per day</p>
            <div className="mt-4 flex h-44 items-end gap-[3px]" role="img" aria-label="Bookings per day chart">
              {days.map(([date, d]) => (
                <div key={date} className="group relative flex h-full flex-1 flex-col justify-end" title={`${formatDateLong(date, "en")}: ${d.total}`}>
                  <div className="flex flex-col justify-end overflow-hidden rounded-t bg-ink/15" style={{ height: `${(d.total / max) * 100}%` }}>
                    <div className="bg-ink" style={{ height: `${d.total ? (d.done / d.total) * 100 : 0}%` }} />
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-faint">Dark = completed, light = booked but not completed. Billed = total of bills made in these days (cancelled bills left out), all three firms.</p>
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="card p-5">
              <p className="font-semibold">By service</p>
              <table className="mt-3 w-full text-sm">
                <thead className="text-left text-xs text-faint">
                  <tr>
                    <th className="py-1 font-semibold">Service</th>
                    <th className="py-1 text-right font-semibold">Booked</th>
                    <th className="py-1 text-right font-semibold">Done</th>
                  </tr>
                </thead>
                <tbody className="num divide-y divide-rule">
                  {s.data.byService.map((r) => (
                    <tr key={r.name_en}>
                      <td className="py-2">{r.name_en}</td>
                      <td className="py-2 text-right">{r.n}</td>
                      <td className="py-2 text-right">{r.completed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {s.data.charges.length > 0 && (
                <>
                  <p className="mt-5 font-semibold">Tests & pharmacy charges</p>
                  <ul className="num mt-2 divide-y divide-rule text-sm">
                    {s.data.charges.map((c) => (
                      <li key={c.department} className="flex justify-between py-2">
                        <span>
                          {DEPARTMENTS[c.department as keyof typeof DEPARTMENTS]?.en ?? c.department} <span className="text-faint">· {c.n}</span>
                        </span>
                        <span className="font-semibold">₹{(c.total ?? 0).toLocaleString("en-IN")}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <p className="mt-4 text-sm text-muted">
                Source: {s.data.bySource.map((r) => `${r.source.replace("_", "-")} ${r.n}`).join(" · ") || "—"}
              </p>
            </section>
            <section className="card p-5">
              <p className="font-semibold">Follow-ups due in the next 7 days</p>
              {s.data.followupsNextWeek.length === 0 ? (
                <p className="mt-3 text-sm text-muted">None.</p>
              ) : (
                <ul className="mt-3 divide-y divide-rule text-sm">
                  {s.data.followupsNextWeek.map((f) => (
                    <li key={`${f.id}-${f.followup_date}`} className="flex justify-between gap-3 py-2">
                      <Link to={`/patients/${f.id}`} className="font-medium hover:underline">
                        {f.name}
                      </Link>
                      <span className="num text-muted">
                        {formatDateLong(f.followup_date, "en")} · {displayMobile(f.phone)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}
    </>
  );
}

function Audit() {
  const a = useAsync(() => get<{ entries: { id: number; at: string; action: string; entity: string; entity_id: string | null; user_name: string | null; user_role: string | null; detail: string | null }[] }>("/reports/audit"), []);
  if (!a.data) return <Skeleton className="h-80" />;
  if (!a.data.entries.length) return <Empty title="No activity yet" />;
  return (
    <ul className="card divide-y divide-rule text-sm">
      {a.data.entries.map((e) => (
        <li key={e.id} className="grid gap-1 px-4 py-3 sm:grid-cols-[11rem_1fr]">
          <span className="num text-muted">{new Date(e.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}</span>
          <span>
            <b>{e.user_name ?? "Patient / system"}</b> {(e as { label?: string }).label ?? e.action.replaceAll("_", " ")} {e.entity}
            {e.entity_id ? <span className="font-mono text-xs text-faint"> {e.entity_id}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ─── Shared bits ────────────────────────────────────────────────────────────

function Stat({ label, value, dark = false, hint }: { label: string; value: ReactNode; dark?: boolean; hint?: ReactNode }) {
  return (
    <div className={`card px-4 py-3 ${dark ? "bg-ink text-paper" : ""}`}>
      <dt className={`text-xs ${dark ? "text-paper/60" : "text-muted"}`}>{label}</dt>
      <dd className="num display mt-0.5 text-3xl">{value}</dd>
      {hint && <p className={`mt-0.5 text-xs ${dark ? "text-paper/60" : "text-faint"}`}>{hint}</p>}
    </div>
  );
}

function DayBar({ date, setDate, children }: { date: string; setDate: (d: string) => void; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDate(addDays(date, -1))}>
        Previous day
      </button>
      <input type="date" className="input num !min-h-9 !w-auto" value={date} max={istNow().date} onChange={(e) => e.target.value && setDate(e.target.value)} />
      <button type="button" className="btn btn-ghost btn-sm" disabled={date >= istNow().date} onClick={() => setDate(addDays(date, 1))}>
        Next day
      </button>
      {children}
    </div>
  );
}

function useRange(days = 1) {
  const today = istNow().date;
  const [from, setFrom] = useState(addDays(today, -(days - 1)));
  const [to, setTo] = useState(today);
  const bar = (extra?: ReactNode) => (
    <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
      <label className="flex items-center gap-1.5 text-sm text-muted">
        From <input type="date" className="input num !min-h-9 !w-auto" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
      </label>
      <label className="flex items-center gap-1.5 text-sm text-muted">
        to <input type="date" className="input num !min-h-9 !w-auto" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} />
      </label>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => (setFrom(today), setTo(today))}>
        Today
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => (setFrom(`${today.slice(0, 7)}-01`), setTo(today))}>
        This month
      </button>
      {extra}
      <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => print()}>
        Print
      </button>
    </div>
  );
  return { from, to, bar };
}

const rangeLabel = (from: string, to: string) => (from === to ? formatDateLong(from, "en") : `${formatDateLong(from, "en")} – ${formatDateLong(to, "en")}`);

// ─── Day collections ────────────────────────────────────────────────────────

type CollBill = {
  id: string;
  number: string;
  total: number;
  cash: number;
  upi: number;
  card: number;
  online: number;
  discount: number;
  discount_reason?: string | null;
  cancelled: boolean;
  cancelled_reason: string | null;
  cancelled_later?: string | null;
  cancelled_name?: string | null;
  bill_date?: string;
  created_at: string;
  patient_name: string;
  patient_uid: string;
  created_name: string | null;
  pay_ref?: string | null;
  adjustments?: { label: string; from: number; to: number | null; reason: string }[];
};
type Money = { total: number; cash: number; upi: number; card: number; online: number; discount: number; bills: number };
type Coll = {
  date: string;
  totals: Money & { lab?: number };
  gross?: Money;
  cancelledToday?: Money;
  payments: { id: string; amount: number; status: "paid" | "refund_due" | "refunded"; method: string | null; payment_id: string | null; paid_at: string | null; patient_name: string; token: string; visit_date: string; visit_status: string }[];
  bills: CollBill[];
  cancellations?: CollBill[];
  daksh?: { byMode: { mode: string; n: number; total: number }[]; refunds: { mode: string; n: number; total: number }[]; sales: number; refunded: number; net: number };
  dayClose?: { opening_cash: number; expected_cash: number; counted_cash: number; variance: number; note: string | null; closed_name: string | null; closed_at: string } | null;
};
type LabReport = { invoices: { id: string; number: string; total: number; cgst: number; sgst: number; status: string; patient_name: string }[]; totals: { count: number; total: number; taxable: number; cgst: number; sgst: number } };

const modes = (b: Pick<CollBill, "online" | "cash" | "upi" | "card">) => [b.online && `Online ${rupee(b.online)}`, b.cash && `Cash ${rupee(b.cash)}`, b.upi && `UPI ${rupee(b.upi)}`, b.card && `Card ${rupee(b.card)}`].filter(Boolean).join(" · ") || "—";

function Collections() {
  const { user } = useAuth();
  const admin = user?.role === "admin";
  const [date, setDate] = useState(istNow().date);
  const [cancelling, setCancelling] = useState<CollBill | null>(null);
  const r = useAsync(() => get<Coll>(`/reports/collections?date=${date}`), [date]);
  const lab = useAsync(() => get<LabReport>(`/reports/lab?from=${date}&to=${date}`), [date, r.data]);
  const minus = r.data?.cancelledToday;
  return (
    <div className="print:text-black">
      <DayBar date={date} setDate={setDate}>
        <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => print()}>
          Print day report
        </button>
      </DayBar>
      {!r.data ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          <p className="display mb-3 text-2xl">Collections · {formatDateLong(date, "en")}</p>
          <dl className="num grid grid-cols-2 gap-3 md:grid-cols-6">
            <Stat dark label="Total collected" value={rupee(r.data.totals.total)} hint={minus?.bills ? `after − ${rupee(minus.total)} cancelled` : undefined} />
            <Stat label="Cash" value={rupee(r.data.totals.cash)} />
            <Stat label="UPI" value={rupee(r.data.totals.upi)} />
            <Stat label="Card" value={rupee(r.data.totals.card)} />
            <Stat label="Online" value={rupee(r.data.totals.online ?? 0)} />
            <Stat label="Bills" value={String(r.data.totals.bills)} />
          </dl>
          {r.data.totals.discount > 0 && <p className="mt-2 text-sm text-muted">Discounts given: {rupee(r.data.totals.discount)}</p>}
          {r.data.bills.length === 0 ? (
            <div className="mt-5">
              <Empty title="No bills on this day" />
            </div>
          ) : (
            <table className="num card mt-5 w-full overflow-hidden text-sm">
              <thead className="bg-paper-2 text-left text-xs text-muted">
                <tr>
                  <th className="px-4 py-2 font-semibold">Time</th>
                  <th className="px-4 py-2 font-semibold">Bill</th>
                  <th className="px-4 py-2 font-semibold">Patient</th>
                  <th className="px-4 py-2 font-semibold">Paid by</th>
                  <th className="px-4 py-2 text-right font-semibold">Amount</th>
                  <th className="px-4 py-2 print:hidden" />
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {r.data.bills.map((b) => {
                  const struck = b.cancelled && !b.cancelled_later;
                  return (
                    <tr key={b.id} className={struck ? "text-faint" : ""}>
                      <td className="px-4 py-2.5">{time(b.created_at)}</td>
                      <td className="px-4 py-2.5">
                        <a href={`/receipt/${b.id}`} target="_blank" rel="noopener" className={`font-semibold hover:underline ${struck ? "line-through" : ""}`}>
                          {b.number}
                        </a>
                        {b.cancelled_later && <span className="chip mt-1 block w-fit bg-amber-soft text-amber">cancelled later on {formatDateLong(b.cancelled_later, "en")}</span>}
                        {struck && <span className="block text-xs">Cancelled: {b.cancelled_reason}</span>}
                      </td>
                      <td className="px-4 py-2.5">
                        {b.patient_name} <span className="text-faint">{b.patient_uid}</span>
                        {b.discount > 0 && <span className="block text-xs text-muted">Discount {rupee(b.discount)}{b.discount_reason ? `: ${b.discount_reason}` : ""}</span>}
                        {(b.adjustments?.length ?? 0) > 0 && <span className="block text-xs text-muted">{b.adjustments!.map((a) => `${a.label} ${a.to === null ? "removed" : `${rupee(a.from)}→${rupee(a.to)}`} (${a.reason})`).join("; ")}</span>}
                      </td>
                      <td className="px-4 py-2.5 text-muted">
                        {modes(b)}
                        {b.pay_ref && <span className="block text-xs text-faint">{b.pay_ref}</span>}
                      </td>
                      <td className={`px-4 py-2.5 text-right font-semibold ${struck ? "line-through" : ""}`}>{rupee(b.total)}</td>
                      <td className="px-4 py-2.5 text-right print:hidden">
                        {admin && !b.cancelled && (
                          <button type="button" className="text-xs font-semibold text-ember-deep hover:underline" onClick={() => setCancelling(b)}>
                            Cancel & re-bill
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {(r.data.cancellations?.length ?? 0) > 0 && (
            <section className="mt-6">
              <p className="display text-xl">Cancelled today · − {rupee(minus?.total ?? 0)}</p>
              <p className="text-sm text-muted">Bills from earlier days cancelled on this day. They stay in their own day's total; here they are taken off.</p>
              <ul className="num card mt-3 divide-y divide-rule text-sm">
                {r.data.cancellations!.map((b) => (
                  <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                    <a href={`/receipt/${b.id}`} target="_blank" rel="noopener" className="font-semibold hover:underline">
                      {b.number}
                    </a>
                    <span className="min-w-0 flex-1">
                      {b.patient_name} <span className="text-faint">· billed {b.bill_date ? formatDateLong(b.bill_date, "en") : ""} · {b.cancelled_reason}</span>
                    </span>
                    <span className="text-muted">{modes(b)}</span>
                    <span className="w-24 text-right font-semibold text-ember-deep">− {rupee(b.total)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <DayClose date={date} data={r.data} onChanged={r.reload} />
          {(lab.data?.invoices.length ?? 0) > 0 && (
            <section className="mt-8">
              <p className="display text-xl">Lotus Diagnostic · {rupee(lab.data!.totals.total)}</p>
              <p className="text-sm text-muted">
                {lab.data!.totals.count} bill{lab.data!.totals.count === 1 ? "" : "s"} for tests, already counted in the total above{lab.data!.totals.cgst + lab.data!.totals.sgst > 0 ? ` · GST ${rupee(lab.data!.totals.cgst + lab.data!.totals.sgst)}` : " · no GST"}
              </p>
              <ul className="num card mt-3 divide-y divide-rule text-sm">
                {lab.data!.invoices.map((l) => (
                  <li key={l.id} className={`flex items-center justify-between gap-3 px-4 py-2.5 ${l.status === "cancelled" ? "text-faint line-through" : ""}`}>
                    <a href={`/lab-invoice/${l.id}`} target="_blank" rel="noopener" className="font-semibold hover:underline">
                      {l.number}
                    </a>
                    <span className="min-w-0 flex-1 truncate">{l.patient_name}</span>
                    <span className="font-semibold">{rupee(l.total)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {r.data.daksh && (r.data.daksh.byMode.length > 0 || r.data.daksh.refunds.length > 0) && (
            <section className="mt-8">
              <p className="display text-xl">Daksh counter · {rupee(r.data.daksh.net)}</p>
              <p className="text-sm text-muted">Pharmacy sales paid at the pharmacy (not through the visit bill), less refunds. Not part of the reception total.</p>
              <ul className="num card mt-3 divide-y divide-rule text-sm">
                {r.data.daksh.byMode.map((m) => (
                  <li key={m.mode} className="flex justify-between px-4 py-2.5">
                    <span className="capitalize">
                      {m.mode} <span className="text-faint">· {m.n}</span>
                    </span>
                    <span className="font-semibold">{rupee(m.total)}</span>
                  </li>
                ))}
                {r.data.daksh.refunds.map((m) => (
                  <li key={`r${m.mode}`} className="flex justify-between px-4 py-2.5 text-ember-deep">
                    <span>
                      Refunds ({m.mode}) <span className="text-faint">· {m.n}</span>
                    </span>
                    <span className="font-semibold">− {rupee(m.total)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {(r.data.payments?.length ?? 0) > 0 && <OnlinePayments list={r.data.payments} canRefund={admin} onChanged={r.reload} />}
        </>
      )}
      {cancelling && <CancelSheet bill={cancelling} onClose={() => setCancelling(null)} onDone={() => r.reload()} />}
    </div>
  );
}

/** Cancel & re-bill: the visit goes back to checkout on the Desk for a new bill. */
function CancelSheet({ bill, onClose, onDone }: { bill: CollBill; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <Sheet open onClose={onClose} title={`Cancel & re-bill ${bill.number}`}>
      {done ? (
        <div className="space-y-4">
          <p className="rounded-2xl bg-sage-soft px-4 py-3 text-sm text-sage">
            {bill.number} is cancelled. {bill.patient_name}'s visit is back at checkout: make the new bill from the Desk. A QR payment on the old bill can pay the new one; medicines already given stay on the bill.
          </p>
          <Link to="/desk" className="btn btn-primary w-full">
            Go to the Desk
          </Link>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await post(`/bills/${bill.id}/cancel`, { reason: reason.trim() });
              setDone(true);
              onDone();
            } catch (err) {
              toast(err instanceof Error ? err.message : String(err), "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="text-sm text-muted">
            {bill.patient_name} · {rupee(bill.total)} ({modes(bill)}). The Lotus Diagnostic bill made with it is cancelled too. The cancellation shows on today's report as a minus; the bill's own day stays as printed.
          </p>
          <label className="block">
            <span className="label">Reason</span>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong test charged" />
          </label>
          <button type="submit" className="btn btn-ember w-full" disabled={busy || reason.trim().length < 3}>
            {busy ? "Cancelling…" : "Cancel bill"}
          </button>
        </form>
      )}
    </Sheet>
  );
}

/** End-of-day cash count for reception. Once closed, only the admin can bill for that day. */
function DayClose({ date, data, onChanged }: { date: string; data: Coll; onChanged: () => void }) {
  const toast = useToast();
  const { user } = useAuth();
  const [opening, setOpening] = useState("");
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const cashIn = data.gross?.cash ?? data.totals.cash;
  const cashOut = data.cancelledToday?.cash ?? 0;
  const expected = (Number(opening) || 0) + cashIn - cashOut;
  const c = data.dayClose;
  if (c) {
    return (
      <section className="card mt-6 p-5">
        <p className="font-semibold">Day closed · reception</p>
        <dl className="num mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted">Opening cash</dt>
            <dd>{rupee(c.opening_cash)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Expected cash</dt>
            <dd>{rupee(c.expected_cash)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Counted</dt>
            <dd>{rupee(c.counted_cash)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Difference</dt>
            <dd className={c.variance === 0 ? "text-sage" : "font-semibold text-ember-deep"}>{c.variance > 0 ? "+" : ""}{rupee(c.variance)}</dd>
          </div>
        </dl>
        <p className="mt-2 text-xs text-muted">
          Closed by {c.closed_name ?? "—"} · {when(c.closed_at)}
          {c.note ? ` · ${c.note}` : ""}
        </p>
        {user?.role === "admin" && (
          <button
            type="button"
            className="btn btn-ghost btn-sm mt-3 print:hidden"
            onClick={async () => {
              try {
                await del(`/reports/day-close?date=${date}`);
                toast("Day reopened");
                onChanged();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              }
            }}
          >
            Reopen day
          </button>
        )}
      </section>
    );
  }
  return (
    <form
      className="card mt-6 grid gap-3 p-5 sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end print:hidden"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const r = await post<{ variance: number }>("/reports/day-close", { date, counter: "reception", openingCash: Number(opening) || 0, countedCash: Number(counted) || 0, ...(note.trim() ? { note: note.trim() } : {}) });
          toast(r.variance === 0 ? "Day closed. Cash matches." : `Day closed. Difference ${rupee(r.variance)}.`);
          onChanged();
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="font-semibold sm:col-span-4">
        Close day · cash expected {rupee(expected)}
        <span className="block text-xs font-normal text-muted">
          Opening + cash on bills {rupee(cashIn)}{cashOut ? ` − cash of bills cancelled today ${rupee(cashOut)}` : ""}. After closing, only the admin can bill for this day.
        </span>
      </p>
      <label className="block">
        <span className="label">Opening cash</span>
        <input className="input num" inputMode="numeric" value={opening} onChange={(e) => setOpening(e.target.value.replace(/\D/g, ""))} placeholder="0" />
      </label>
      <label className="block">
        <span className="label">Cash counted</span>
        <input className="input num" inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value.replace(/\D/g, ""))} placeholder="0" />
      </label>
      <label className="block">
        <span className="label">Note</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy || counted === ""}>
        Close day
      </button>
      {counted !== "" && <p className={`text-sm sm:col-span-4 ${(Number(counted) || 0) - expected === 0 ? "text-sage" : "text-ember-deep"}`}>Difference: {rupee((Number(counted) || 0) - expected)}</p>}
    </form>
  );
}

const PAY_STATUS = { paid: ["Paid", "bg-sage-soft text-sage"], refund_due: ["Refund due", "bg-ember-soft text-ember-deep"], refunded: ["Refunded", "bg-paper-2 text-muted"] } as const;

/** Razorpay payments for OPD fees: paid in advance, refunds owed after cancellations. */
function OnlinePayments({ list, canRefund, onChanged }: { list: Coll["payments"]; canRefund: boolean; onChanged: () => void }) {
  const dialog = useDialog();
  const toast = useToast();
  return (
    <section className="mt-8">
      <p className="display mb-3 text-xl">Online OPD payments</p>
      <ul className="card divide-y divide-rule text-sm">
        {list.map((p) => (
          <li key={p.id} className="num flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
            <span className="min-w-0 flex-1">
              <b>{p.patient_name}</b> <span className="text-muted">· {p.token} · visit {formatDateLong(p.visit_date, "en")}</span>
              <span className="block text-xs text-faint">
                {p.method ?? "online"} · {p.payment_id}
                {p.paid_at ? ` · ${when(p.paid_at)}` : ""}
              </span>
            </span>
            <span className={`chip ${PAY_STATUS[p.status][1]}`}>{PAY_STATUS[p.status][0]}</span>
            <span className="w-20 text-right font-semibold">{rupee(p.amount)}</span>
            {canRefund && p.status !== "refunded" && (
              <button
                type="button"
                className="text-xs font-semibold text-ember-deep hover:underline print:hidden"
                onClick={async () => {
                  if (!(await dialog.confirm({ title: `Refund ${rupee(p.amount)} to ${p.patient_name}?`, body: "The refund goes back through Razorpay and reaches the patient in 5–7 days.", confirm: "Refund", danger: true }))) return;
                  try {
                    await post(`/payments/${p.id}/refund`);
                    toast("Refund started. It reaches the patient in 5–7 days.");
                    onChanged();
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e), "error");
                  }
                }}
              >
                Refund
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ─── Firm settlement ────────────────────────────────────────────────────────

type FirmBlock = { gross: number; cancelled: number; net: number; documents: { number: string | null; bill: string; date: string; amount: number; cancelledOn: string | null }[] };
type SettlementData = { dsp: FirmBlock; lotus: FirmBlock & { toTransfer: number }; daksh: FirmBlock & { toTransfer: number; qrIntoDsp: { total: number; payments: { id: string; amount: number; method: string; date: string; number: string | null }[] } } };

function Settlement() {
  const { from, to, bar } = useRange();
  const r = useAsync(() => get<SettlementData>(`/reports/settlement?from=${from}&to=${to}`), [from, to]);
  return (
    <div>
      {bar()}
      <p className="display mb-1 text-2xl">Firm settlement · {rangeLabel(from, to)}</p>
      <p className="mb-4 text-sm text-muted">Money DSP Neuro Center's reception collected for Lotus Diagnostic and Daksh Medical Store, less cancellations: the amount to transfer to each firm's account.</p>
      {!r.data ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          <dl className="num grid gap-3 md:grid-cols-3">
            <Stat label="DSP Neuro Center (own)" value={rupee(r.data.dsp.net)} hint={r.data.dsp.cancelled ? `${rupee(r.data.dsp.gross)} − ${rupee(r.data.dsp.cancelled)} cancelled` : "consultations, procedures, extras"} />
            <Stat dark label="Transfer to Lotus Diagnostic" value={rupee(r.data.lotus.toTransfer)} hint={r.data.lotus.cancelled ? `${rupee(r.data.lotus.gross)} − ${rupee(r.data.lotus.cancelled)} cancelled` : "test bills (LD)"} />
            <Stat dark label="Transfer to Daksh Medical Store" value={rupee(r.data.daksh.toTransfer)} hint={`checkout medicines ${rupee(r.data.daksh.net)}${r.data.daksh.qrIntoDsp.total ? ` + pharmacy QR into DSP ${rupee(r.data.daksh.qrIntoDsp.total)}` : ""}`} />
          </dl>
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            {(["lotus", "daksh"] as const).map((f) => (
              <section key={f} className="card p-5">
                <p className="font-semibold">{FIRM_NAME[f]}</p>
                {r.data![f].documents.length === 0 ? (
                  <p className="mt-2 text-sm text-muted">Nothing collected.</p>
                ) : (
                  <ul className="num mt-2 divide-y divide-rule text-sm">
                    {r.data![f].documents.map((d, i) => (
                      <li key={i} className={`flex justify-between gap-3 py-2 ${d.amount < 0 ? "text-ember-deep" : ""}`}>
                        <span>
                          {d.number ?? "Medicines"} <span className="text-faint">· {d.bill} · {formatDateLong(d.date, "en")}{d.amount < 0 ? " · cancelled" : d.cancelledOn ? ` · cancelled later (${d.cancelledOn})` : ""}</span>
                        </span>
                        <span className="font-semibold">{d.amount < 0 ? `− ${rupee(-d.amount)}` : rupee(d.amount)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {f === "daksh" && r.data!.daksh.qrIntoDsp.payments.length > 0 && (
                  <>
                    <p className="mt-4 text-sm font-semibold">Pharmacy QR payments into DSP's account</p>
                    <ul className="num mt-1 divide-y divide-rule text-sm">
                      {r.data!.daksh.qrIntoDsp.payments.map((p) => (
                        <li key={p.id} className="flex justify-between py-2">
                          <span>
                            {p.number ?? "Pharmacy bill"} <span className="text-faint">· {p.method === "razorpay_qr" ? "Razorpay QR" : "clinic UPI QR"}</span>
                          </span>
                          <span className="font-semibold">{rupee(p.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ─── UPI / card check ───────────────────────────────────────────────────────

type QrRow = { id: string; purpose: string; firm: string; amount: number; method: string; status: string; utr: string | null; payment_id: string | null; refund_id: string | null; created_at: string; paid_at: string | null; created_name: string | null; bill_number: string | null; bill_cancelled: number | null; sale_number: string | null };
type Recon = {
  requests: QrRow[];
  bills: { id: string; number: string; upi: number; card: number; pay_ref: string | null; cancelled: boolean; created_at: string; patient_name: string; created_name: string | null; collect_id: string | null; missingRef: boolean }[];
  attention: QrRow[];
  totals: { upiByQr: number; upiOther: number; card: number; missingRef: number; qrPaidByFirm: { firm: string; total: number }[] };
};
const QR_STATUS: Record<string, string> = { open: "bg-paper-2 text-muted", paid: "bg-amber-soft text-amber", used: "bg-sage-soft text-sage", cancelled: "bg-paper-2 text-faint", paid_orphan: "bg-ember-soft text-ember-deep", refunded: "bg-paper-2 text-muted" };

function QrList({ rows, onRefund }: { rows: QrRow[]; onRefund?: (q: QrRow) => void }) {
  return (
    <ul className="num card divide-y divide-rule text-sm">
      {rows.map((q) => (
        <li key={q.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
          <span className="w-14 text-muted">{time(q.created_at)}</span>
          <span className="min-w-0 flex-1">
            {q.method === "razorpay_qr" ? "Razorpay QR" : "UPI QR"} · {q.purpose === "visit" ? "visit" : "pharmacy"} · {FIRM_NAME[q.firm] ?? q.firm}
            <span className="block text-xs text-faint">
              {[q.utr && `UTR ${q.utr}`, q.payment_id, q.refund_id && `refund ${q.refund_id}`, q.created_name].filter(Boolean).join(" · ")}
              {q.bill_number ? ` · bill ${q.bill_number}${q.bill_cancelled ? " (cancelled)" : ""}` : q.sale_number ? ` · ${q.sale_number}` : ""}
            </span>
          </span>
          <span className={`chip ${QR_STATUS[q.status] ?? ""}`}>{q.status === "paid_orphan" ? "paid after closing" : q.status === "paid" ? "paid, not used" : q.status}</span>
          <span className="w-20 text-right font-semibold">{rupee(q.amount)}</span>
          {onRefund && q.method === "razorpay_qr" && ["paid", "paid_orphan"].includes(q.status) && (
            <button type="button" className="text-xs font-semibold text-ember-deep hover:underline print:hidden" onClick={() => onRefund(q)}>
              Refund
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Reconciliation() {
  const toast = useToast();
  const { user } = useAuth();
  const [date, setDate] = useState(istNow().date);
  const [refund, setRefund] = useState<QrRow | null>(null);
  const [reason, setReason] = useState("");
  const r = useAsync(() => get<Recon>(`/reports/reconciliation?date=${date}`), [date]);
  return (
    <div>
      <DayBar date={date} setDate={setDate}>
        <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => print()}>
          Print
        </button>
      </DayBar>
      <p className="display mb-1 text-2xl">UPI / card check · {formatDateLong(date, "en")}</p>
      <p className="mb-4 text-sm text-muted">Match these against the bank statement and the card machine's settlement slip.</p>
      {!r.data ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          <dl className="num grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="UPI by QR" value={rupee(r.data.totals.upiByQr)} />
            <Stat label="UPI (other, with UTR)" value={rupee(r.data.totals.upiOther)} />
            <Stat label="Card" value={rupee(r.data.totals.card)} />
            <Stat label="Without a reference" value={String(r.data.totals.missingRef)} hint="bills" />
          </dl>
          {r.data.attention.length > 0 && (
            <section className="mt-6">
              <p className="display text-xl text-ember-deep">Needs a look</p>
              <p className="mb-2 text-sm text-muted">Money received that no bill used (any day). Use it on the patient's bill, or refund a Razorpay payment.</p>
              <QrList rows={r.data.attention} onRefund={user?.role === "admin" ? (q) => (setRefund(q), setReason("")) : undefined} />
            </section>
          )}
          <section className="mt-6">
            <p className="display mb-2 text-xl">Bills with UPI or card</p>
            {r.data.bills.length === 0 ? (
              <Empty title="None on this day" />
            ) : (
              <ul className="num card divide-y divide-rule text-sm">
                {r.data.bills.map((b) => (
                  <li key={b.id} className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 ${b.cancelled ? "text-faint line-through" : ""}`}>
                    <span className="w-14 text-muted">{time(b.created_at)}</span>
                    <a href={`/receipt/${b.id}`} target="_blank" rel="noopener" className="font-semibold hover:underline">
                      {b.number}
                    </a>
                    <span className="min-w-0 flex-1">
                      {b.patient_name}
                      <span className={`block text-xs ${b.missingRef ? "text-ember-deep" : "text-faint"}`}>{b.pay_ref ?? "No reference"}{b.collect_id ? " · QR" : ""}</span>
                    </span>
                    <span className="text-muted">{[b.upi && `UPI ${rupee(b.upi)}`, b.card && `Card ${rupee(b.card)}`].filter(Boolean).join(" · ")}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="mt-6">
            <p className="display mb-2 text-xl">All QR requests</p>
            {r.data.requests.length === 0 ? <Empty title="No QR requests on this day" /> : <QrList rows={r.data.requests} />}
            {r.data.totals.qrPaidByFirm.length > 0 && <p className="mt-2 text-sm text-muted">Received by QR: {r.data.totals.qrPaidByFirm.map((f) => `${FIRM_NAME[f.firm] ?? f.firm} ${rupee(f.total)}`).join(" · ")}</p>}
          </section>
        </>
      )}
      {refund && (
        <Sheet open onClose={() => setRefund(null)} title={`Refund ${rupee(refund.amount)}`}>
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await post(`/collect/${refund.id}/refund`, { reason: reason.trim() });
                toast("Refund started through Razorpay");
                setRefund(null);
                r.reload();
              } catch (err) {
                toast(err instanceof Error ? err.message : String(err), "error");
              }
            }}
          >
            <p className="text-sm text-muted">Razorpay payment {refund.payment_id} goes back to the payer in 5–7 days.</p>
            <label className="block">
              <span className="label">Reason</span>
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. paid after the QR was closed" />
            </label>
            <button type="submit" className="btn btn-ember w-full" disabled={reason.trim().length < 3}>
              Refund
            </button>
          </form>
        </Sheet>
      )}
    </div>
  );
}

// ─── Unbilled visits ────────────────────────────────────────────────────────

type UnbilledData = {
  visits: { id: string; date: string; status: string; stage: string | null; token_no: number; service_code: string; patient_id: string; patient_name: string; patient_uid: string; patient_phone: string; charges: number; cancelled_bills: number }[];
  forced: { id: string; at: string; date: string; user_name: string | null; patient_name: string; patient_uid: string; service_code: string; token_no: number; billed: boolean; detail: string | null }[];
  prepaid: { id: string; amount: number; unapplied: number; payment_id: string | null; date: string; status: string; patient_name: string; patient_uid: string; bill_number: string | null }[];
};
const tok = (code: string, n: number) => `${code}-${String(n).padStart(2, "0")}`;

function Unbilled() {
  const { from, to, bar } = useRange(7);
  const r = useAsync(() => get<UnbilledData>(`/reports/unbilled?from=${from}&to=${to}`), [from, to]);
  return (
    <div>
      {bar()}
      <p className="display mb-4 text-2xl">Unbilled visits · {rangeLabel(from, to)}</p>
      {!r.data ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-6">
          <section>
            <p className="display mb-1 text-xl">Charges with no bill</p>
            <p className="mb-2 text-sm text-muted">Visits completed, or left from an earlier day, with tests or medicines done and no bill.</p>
            {r.data.visits.length === 0 ? (
              <Empty title="None" />
            ) : (
              <ul className="num card divide-y divide-rule text-sm">
                {r.data.visits.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                    <span className="w-28 text-muted">{formatDateLong(v.date, "en")}</span>
                    <Link to={`/patients/${v.patient_id}`} className="min-w-0 flex-1 font-medium hover:underline">
                      {v.patient_name} <span className="text-faint">· {v.patient_uid} · {tok(v.service_code, v.token_no)} · {v.status}{v.cancelled_bills ? " · bill cancelled" : ""}</span>
                    </Link>
                    <span className="text-muted">{displayMobile(v.patient_phone)}</span>
                    <span className="w-20 text-right font-semibold">{rupee(v.charges)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <p className="display mb-1 text-xl">Closed without a bill</p>
            {r.data.forced.length === 0 ? (
              <Empty title="None" />
            ) : (
              <ul className="num card divide-y divide-rule text-sm">
                {r.data.forced.map((f) => {
                  const d = f.detail ? (JSON.parse(f.detail) as { reason?: string | null; unbilled?: number }) : {};
                  return (
                    <li key={`${f.id}-${f.at}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                      <span className="w-28 text-muted">{when(f.at)}</span>
                      <span className="min-w-0 flex-1">
                        {f.patient_name} <span className="text-faint">· {tok(f.service_code, f.token_no)} · by {f.user_name ?? "—"}{d.reason ? ` · ${d.reason}` : ""}</span>
                      </span>
                      {d.unbilled ? <span className="font-semibold">{rupee(d.unbilled)}</span> : null}
                      <span className={`chip ${f.billed ? "bg-sage-soft text-sage" : "bg-ember-soft text-ember-deep"}`}>{f.billed ? "billed later" : "no bill"}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section>
            <p className="display mb-1 text-xl">Online payments not used on a bill</p>
            {r.data.prepaid.length === 0 ? (
              <Empty title="None" />
            ) : (
              <ul className="num card divide-y divide-rule text-sm">
                {r.data.prepaid.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                    <span className="w-28 text-muted">{formatDateLong(p.date, "en")}</span>
                    <span className="min-w-0 flex-1">
                      {p.patient_name} <span className="text-faint">· {p.payment_id} · paid {rupee(p.amount)}{p.bill_number ? ` · bill ${p.bill_number}` : " · no bill"}</span>
                    </span>
                    <span className="w-20 text-right font-semibold text-ember-deep">{rupee(p.unapplied)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

// ─── GST document summary ───────────────────────────────────────────────────

type DocSeries = { series: string; name: string; prefix: string; first: string; last: string; issued: number; cancelled: number; voided: string[]; missing: number };

function Documents() {
  const { from, to, bar } = useRange(30);
  const r = useAsync(() => get<{ series: DocSeries[] }>(`/reports/documents?from=${from}&to=${to}`), [from, to]);
  return (
    <div>
      {bar()}
      <p className="display mb-1 text-2xl">Documents issued · {rangeLabel(from, to)}</p>
      <p className="mb-4 text-sm text-muted">For GSTR-1 Table 13. Each firm files its own: DSP receipts, Lotus Diagnostic (LD), Daksh Medical Store (PH, CN, DN).</p>
      {!r.data ? (
        <Skeleton className="h-64" />
      ) : r.data.series.length === 0 ? (
        <Empty title="No documents in these dates" />
      ) : (
        <table className="num card w-full overflow-hidden text-sm">
          <thead className="bg-paper-2 text-left text-xs text-muted">
            <tr>
              <th className="px-4 py-2 font-semibold">Document</th>
              <th className="px-4 py-2 font-semibold">From</th>
              <th className="px-4 py-2 font-semibold">To</th>
              <th className="px-4 py-2 text-right font-semibold">Issued</th>
              <th className="px-4 py-2 text-right font-semibold">Cancelled</th>
              <th className="px-4 py-2 text-right font-semibold">Net</th>
              <th className="px-4 py-2 font-semibold">Gaps</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {r.data.series.map((s) => (
              <tr key={s.prefix}>
                <td className="px-4 py-2.5">
                  {s.name} <span className="text-faint">{s.prefix}</span>
                </td>
                <td className="px-4 py-2.5">{s.first}</td>
                <td className="px-4 py-2.5">{s.last}</td>
                <td className="px-4 py-2.5 text-right">{s.issued}</td>
                <td className="px-4 py-2.5 text-right">{s.cancelled}</td>
                <td className="px-4 py-2.5 text-right font-semibold">{s.issued - s.cancelled}</td>
                <td className="px-4 py-2.5 text-xs">
                  {s.voided.length > 0 && <span className="block text-muted">Not used (failed save): {s.voided.join(", ")}</span>}
                  {s.missing > 0 && <span className="block text-ember-deep">{s.missing} number(s) issued on other dates or missing</span>}
                  {!s.voided.length && !s.missing && <span className="text-faint">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ─── Business (owner) ───────────────────────────────────────────────────────

type BusinessData = {
  revenue: { bills: number; total: number; discount: number };
  byFirm: { firm: string; name: string; total: number }[];
  byDepartment: { key: string; name: string; n: number; amount: number }[];
  byDoctor: { name: string; bills: number; total: number; clinic: number }[];
  referralFees: { name: string; n: number; amount: number }[];
  discountsByUser: { name: string; n: number; amount: number; list: { number: string; amount: number; reason: string | null }[] }[];
  cancellations: { id: string; number: string; date: string; total: number; cancelled_reason: string | null; cancelled_date: string | null; cancelled_name: string | null; patient_name: string }[];
  refunds: { at: string; entity: string; user_name: string | null; detail: { amount?: number; reason?: string } | null }[];
  lotusGst: { month: string; sac: string; gstRate: number; invoices: number; taxable: number; cgst: number; sgst: number; total: number; type: string }[];
};

function Business() {
  const { from, to, bar } = useRange(30);
  const r = useAsync(() => get<BusinessData>(`/reports/business?from=${from}&to=${to}`), [from, to]);
  const d = r.data;
  const List = ({ title, rows }: { title: string; rows: [ReactNode, ReactNode][] }) => (
    <section className="card p-5">
      <p className="font-semibold">{title}</p>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted">None.</p>
      ) : (
        <ul className="num mt-2 divide-y divide-rule text-sm">
          {rows.map(([a, b], i) => (
            <li key={i} className="flex justify-between gap-3 py-2">
              <span>{a}</span>
              <span className="font-semibold">{b}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
  return (
    <div>
      {bar(
        <a className="btn btn-ghost btn-sm" href={`/api/reports/business/lotus.csv?from=${from}&to=${to}`}>
          <DownloadSimple size={16} /> Lotus GST (CSV)
        </a>,
      )}
      <p className="display mb-1 text-2xl">Business · {rangeLabel(from, to)}</p>
      <p className="mb-4 text-sm text-muted">From bills actually made (cancelled bills left out). Pharmacy counter sales are in the pharmacy reports.</p>
      {!d ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-6">
          <dl className="num grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat dark label="Billed" value={rupee(d.revenue.total)} hint={`${d.revenue.bills} bills`} />
            {d.byFirm.map((f) => (
              <Stat key={f.firm} label={f.name} value={rupee(f.total)} />
            ))}
          </dl>
          <div className="grid gap-6 lg:grid-cols-2">
            <List title="By department (before discount)" rows={d.byDepartment.map((x) => [<>{x.name} <span className="text-faint">· {x.n}</span></>, rupee(x.amount)])} />
            <List title="By doctor (visit doctor)" rows={d.byDoctor.map((x) => [<>{x.name} <span className="text-faint">· {x.bills} bills · clinic {rupee(x.clinic)}</span></>, rupee(x.total)])} />
            <List title="Other doctors' fees on bills" rows={d.referralFees.map((x) => [<>{x.name} <span className="text-faint">· {x.n}</span></>, rupee(x.amount)])} />
            <section className="card p-5">
              <p className="font-semibold">Discounts by staff · {rupee(d.revenue.discount)}</p>
              {d.discountsByUser.length === 0 ? (
                <p className="mt-2 text-sm text-muted">None.</p>
              ) : (
                <ul className="num mt-2 divide-y divide-rule text-sm">
                  {d.discountsByUser.map((u) => (
                    <li key={u.name} className="py-2">
                      <p className="flex justify-between">
                        <span>
                          {u.name} <span className="text-faint">· {u.n}</span>
                        </span>
                        <span className="font-semibold">{rupee(u.amount)}</span>
                      </p>
                      <p className="text-xs text-muted">{u.list.map((x) => `${x.number} ${rupee(x.amount)}${x.reason ? `: ${x.reason}` : ""}`).join(" · ")}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <List title="Cancelled bills" rows={d.cancellations.map((x) => [<>{x.number} <span className="text-faint">· {x.patient_name} · {x.cancelled_date ?? x.date} · {x.cancelled_name ?? ""} · {x.cancelled_reason}</span></>, rupee(x.total)])} />
            <List title="Refunds" rows={d.refunds.map((x) => [<>{when(x.at)} <span className="text-faint">· {x.entity === "collect" ? "QR payment" : "online payment"} · {x.user_name ?? ""}{x.detail?.reason ? ` · ${x.detail.reason}` : ""}</span></>, rupee(x.detail?.amount ?? 0)])} />
          </div>
          <section className="card p-5">
            <p className="font-semibold">Lotus Diagnostic GST summary (B2C)</p>
            {d.lotusGst.length === 0 ? (
              <p className="mt-2 text-sm text-muted">No Lotus bills in these dates.</p>
            ) : (
              <table className="num mt-2 w-full text-sm">
                <thead className="text-left text-xs text-faint">
                  <tr>
                    <th className="py-1 font-semibold">Month</th>
                    <th className="py-1 font-semibold">SAC</th>
                    <th className="py-1 font-semibold">Type</th>
                    <th className="py-1 text-right font-semibold">Bills</th>
                    <th className="py-1 text-right font-semibold">Taxable</th>
                    <th className="py-1 text-right font-semibold">CGST</th>
                    <th className="py-1 text-right font-semibold">SGST</th>
                    <th className="py-1 text-right font-semibold">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {d.lotusGst.map((g) => (
                    <tr key={`${g.month}-${g.sac}-${g.gstRate}`}>
                      <td className="py-2">{g.month}</td>
                      <td className="py-2">{g.sac}</td>
                      <td className="py-2">
                        {g.type} <span className="text-faint">{g.gstRate}%</span>
                      </td>
                      <td className="py-2 text-right">{g.invoices}</td>
                      <td className="py-2 text-right">{rupee(g.taxable)}</td>
                      <td className="py-2 text-right">{rupee(g.cgst)}</td>
                      <td className="py-2 text-right">{rupee(g.sgst)}</td>
                      <td className="py-2 text-right font-semibold">{rupee(g.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
