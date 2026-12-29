import { DEPARTMENTS, addDays, displayMobile, formatDateLong, istNow } from "@dsp/shared";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Empty, PageHead, Skeleton, useAsync, useToast } from "../components/ui";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";

type Summary = {
  byDay: { date: string; status: string; n: number }[];
  byService: { name_en: string; fee: number | null; n: number; completed: number; paid_visits: number }[];
  bySource: { source: string; n: number }[];
  newPatients: number;
  followupsNextWeek: { followup_date: string; id: string; uid: string; name: string; phone: string }[];
  charges: { department: string; n: number; total: number }[];
};

export default function Reports() {
  const { can } = useAuth();
  const today = istNow().date;
  const [range, setRange] = useState(30);
  const from = addDays(today, -(range - 1));
  const s = useAsync(() => get<Summary>(`/reports/summary?from=${from}&to=${today}`), [from, today]);
  const [tab, setTab] = useState<"summary" | "audit" | "collections">("collections");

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
  const revenue = (s.data?.byService ?? []).reduce((sum, r) => sum + (r.fee ?? 0) * r.paid_visits, 0) + (s.data?.charges ?? []).reduce((sum, r) => sum + (r.total ?? 0), 0);

  return (
    <>
      <PageHead
        title="Reports"
        actions={
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={`btn btn-sm ${tab === "collections" ? "btn-primary" : "btn-ghost"}`} onClick={() => setTab("collections")}>
              Day collections
            </button>
            {can("audit.view") && (
              <button type="button" className={`btn btn-sm ${tab === "audit" ? "btn-primary" : "btn-ghost"}`} onClick={() => setTab(tab === "audit" ? "summary" : "audit")}>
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
              ["Est. fees", revenue ? `₹${revenue.toLocaleString("en-IN")}` : "—"],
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
            <p className="mt-2 text-xs text-faint">Dark = completed, light = booked but not completed. Est. fees = consultation fees set for each service (follow-ups skipped) + charges entered by departments.</p>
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
            <b>{e.user_name ?? "Patient / system"}</b> {e.action.replace("_", " ")} {e.entity}
            {e.entity_id ? <span className="font-mono text-xs text-faint"> {e.entity_id}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

type Coll = {
  date: string;
  totals: { bills: number; total: number; cash: number; upi: number; card: number; online: number; discount: number; lab?: number };
  payments: { id: string; amount: number; status: "paid" | "refund_due" | "refunded"; method: string | null; payment_id: string | null; paid_at: string | null; patient_name: string; token: string; visit_date: string; visit_status: string }[];
  bills: { id: string; number: string; total: number; cash: number; upi: number; card: number; online: number; discount: number; cancelled: boolean; cancelled_reason: string | null; created_at: string; patient_name: string; patient_uid: string; created_name: string | null; pay_ref?: string | null }[];
};
type LabReport = { invoices: { id: string; number: string; total: number; cgst: number; sgst: number; status: string; patient_name: string }[]; totals: { count: number; total: number; taxable: number; cgst: number; sgst: number } };

function Collections() {
  const { can } = useAuth();
  const [date, setDate] = useState(istNow().date);
  const r = useAsync(() => get<Coll>(`/reports/collections?date=${date}`), [date]);
  const lab = useAsync(() => get<LabReport>(`/reports/lab?from=${date}&to=${date}`), [date, r.data]);
  const rupee = (n: number) => `₹${n.toLocaleString("en-IN")}`;
  return (
    <div className="print:text-black">
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDate(addDays(date, -1))}>
          Previous day
        </button>
        <input type="date" className="input num !min-h-9 !w-auto" value={date} max={istNow().date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <button type="button" className="btn btn-ghost btn-sm" disabled={date >= istNow().date} onClick={() => setDate(addDays(date, 1))}>
          Next day
        </button>
        <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => print()}>
          Print day report
        </button>
      </div>
      {!r.data ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          <p className="display mb-3 text-2xl">Collections · {formatDateLong(date, "en")}</p>
          <dl className="num grid grid-cols-2 gap-3 md:grid-cols-6">
            {[
              ["Total collected", rupee(r.data.totals.total)],
              ["Cash", rupee(r.data.totals.cash)],
              ["UPI", rupee(r.data.totals.upi)],
              ["Card", rupee(r.data.totals.card)],
              ["Online", rupee(r.data.totals.online ?? 0)],
              ["Bills", String(r.data.totals.bills)],
            ].map(([k, v], i) => (
              <div key={k} className={`card px-4 py-3 ${i === 0 ? "bg-ink text-paper" : ""}`}>
                <dt className={`text-xs ${i === 0 ? "text-paper/60" : "text-muted"}`}>{k}</dt>
                <dd className="display mt-0.5 text-3xl">{v}</dd>
              </div>
            ))}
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
                {r.data.bills.map((b) => (
                  <tr key={b.id} className={b.cancelled ? "text-faint line-through" : ""}>
                    <td className="px-4 py-2.5">{new Date(b.created_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })}</td>
                    <td className="px-4 py-2.5">
                      <a href={`/receipt/${b.id}`} target="_blank" rel="noopener" className="font-semibold hover:underline">
                        {b.number}
                      </a>
                    </td>
                    <td className="px-4 py-2.5">
                      {b.patient_name} <span className="text-faint">{b.patient_uid}</span>
                    </td>
                    <td className="px-4 py-2.5 text-muted">{[b.online && `Online ${rupee(b.online)}`, b.cash && `Cash ${rupee(b.cash)}`, b.upi && `UPI ${rupee(b.upi)}`, b.card && `Card ${rupee(b.card)}`].filter(Boolean).join(" · ") || "—"}
                      {b.pay_ref && <span className="block text-xs text-faint">{b.pay_ref}</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold">{rupee(b.total)}</td>
                    <td className="px-4 py-2.5 text-right print:hidden">
                      {can("settings.manage") && !b.cancelled && (
                        <button
                          type="button"
                          className="text-xs font-semibold text-ember-deep hover:underline"
                          onClick={async () => {
                            const reason = prompt("Reason for cancelling this bill");
                            if (!reason || reason.trim().length < 3) return;
                            await post(`/bills/${b.id}/cancel`, { reason });
                            r.reload();
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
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
          {(r.data.payments?.length ?? 0) > 0 && <OnlinePayments list={r.data.payments} canRefund={can("settings.manage")} onChanged={r.reload} />}
        </>
      )}
    </div>
  );
}

const PAY_STATUS = { paid: ["Paid", "bg-sage-soft text-sage"], refund_due: ["Refund due", "bg-ember-soft text-ember-deep"], refunded: ["Refunded", "bg-paper-2 text-muted"] } as const;

/** Razorpay payments for OPD fees: paid in advance, refunds owed after cancellations. */
function OnlinePayments({ list, canRefund, onChanged }: { list: Coll["payments"]; canRefund: boolean; onChanged: () => void }) {
  const toast = useToast();
  const rupee = (n: number) => `₹${n.toLocaleString("en-IN")}`;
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
                {p.paid_at ? ` · ${new Date(p.paid_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" })}` : ""}
              </span>
            </span>
            <span className={`chip ${PAY_STATUS[p.status][1]}`}>{PAY_STATUS[p.status][0]}</span>
            <span className="w-20 text-right font-semibold">{rupee(p.amount)}</span>
            {canRefund && p.status !== "refunded" && (
              <button
                type="button"
                className="text-xs font-semibold text-ember-deep hover:underline print:hidden"
                onClick={async () => {
                  if (!confirm(`Refund ${rupee(p.amount)} to ${p.patient_name} through Razorpay?`)) return;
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
