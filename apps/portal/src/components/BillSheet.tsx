import { ArrowCounterClockwise, Flask, PencilSimple, Pill, Plus, Printer, QrCode, Trash, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { Visit } from "../lib/workflow";
import { QrCollect, usePayOptions } from "./QrCollect";
import { TestSearch } from "./TestPicker";
import { Sheet, Skeleton, useToast } from "./ui";

/** A bill line. Lines with a `key` come from the visit and are locked; the rest were added here. */
type Item = { label: string; amount: number; source?: string; testId?: string; key?: string; dept?: string };
/** A change to a locked line, with the reason (sent to the server and kept on the bill). */
type Adj = { newAmount?: number; removed?: boolean; reason: string };
type Mode = "cash" | "upi_qr" | "rzp_qr" | "upi" | "card" | "split";
type LabRef = { id: string; number: string; total: number };
type Draft = {
  items?: Item[];
  prepaid?: number;
  existing?: { id: string; number: string; total: number };
  rules?: { discountCapPct: number; requireUtr: boolean };
  dayClosed?: boolean;
  cancelledBill?: { number: string; cancelled_reason: string | null } | null;
};
/** Lines billed by Lotus Diagnostic (lab and imaging). */
const isLab = (i: Item) => i.source === "test" || i.source === "lab";
/** Daksh Medical Store's checkout medicines: not discounted on the visit bill. */
const isPharmacy = (i: Item) => i.source === "pharmacy";
const UTR_OK = /^[A-Za-z0-9]{6,30}$/;
const clean = (s: string) => s.replace(/[\s-]+/g, "");

const rupee = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** Checkout: one bill for consultation + tests + pharmacy, then complete the visit. */
export default function BillSheet({ visit, onClose, onDone }: { visit: Visit; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { user } = useAuth();
  const admin = user?.role === "admin";
  const [draft, setDraft] = useState<Item[] | null>(null);
  const [adj, setAdj] = useState<Record<string, Adj>>({});
  const [extras, setExtras] = useState<Item[]>([]);
  const [editing, setEditing] = useState<{ key: string; removing: boolean; amount: string; reason: string } | null>(null);
  const [info, setInfo] = useState<Omit<Draft, "items" | "existing">>({});
  const [discount, setDiscount] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [mode, setMode] = useState<Mode>("cash");
  const [split, setSplit] = useState({ cash: "", upi: "" });
  const [payRef, setPayRef] = useState("");
  const [refundPrepaid, setRefundPrepaid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ id: string; number: string; total: number; lab?: LabRef | null } | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  // A QR payment already received; kept so the bill can be saved again if saving failed.
  const [paidQr, setPaidQr] = useState<string | null>(null);
  const [addingTest, setAddingTest] = useState(false);
  // "Complete without bill": the reason typed (null = not asked yet).
  const [noBill, setNoBill] = useState<string | null>(null);
  const opts = usePayOptions("visit");

  useEffect(() => {
    get<Draft>(`/visits/${visit.id}/bill-draft`)
      .then(async (r) => {
        if (r.existing) {
          const b = await get<{ labInvoice: LabRef | null }>(`/bills/${r.existing.id}`).catch(() => ({ labInvoice: null }));
          setCreated({ ...r.existing, lab: b.labInvoice });
        } else {
          setDraft(r.items ?? []);
          setInfo({ prepaid: r.prepaid ?? 0, rules: r.rules, dayClosed: r.dayClosed, cancelledBill: r.cancelledBill });
        }
      })
      .catch((e) => toast(e.message, "error"));
  }, [visit.id]);

  const rules = info.rules ?? { discountCapPct: 10, requireUtr: true };
  const prepaid = info.prepaid ?? 0;
  const locked = (draft ?? []).filter((d) => !adj[d.key!]?.removed).map((d) => ({ ...d, amount: adj[d.key!]?.newAmount ?? d.amount }));
  const items = [...locked, ...extras];
  const subtotal = items.reduce((s, i) => s + (i.amount || 0), 0);
  // Medicines are left out of the discount (the pharmacy bill has its own).
  const base = items.filter((i) => !isPharmacy(i)).reduce((s, i) => s + (i.amount || 0), 0);
  const cap = Math.floor((base * rules.discountCapPct) / 100);
  const disc = Math.min(Number(discount) || 0, base);
  const total = subtotal - disc;
  // Money already paid online (Razorpay) counts first; the rest is collected at the desk.
  const online = refundPrepaid ? 0 : Math.min(prepaid, total);
  const due = total - online;
  const pay =
    mode === "split"
      ? { cash: Number(split.cash) || 0, upi: Number(split.upi) || 0, card: 0, online }
      : { cash: mode === "cash" ? due : 0, upi: mode === "upi" || mode === "upi_qr" || mode === "rzp_qr" ? due : 0, card: mode === "card" ? due : 0, online };
  const paid = pay.cash + pay.upi + pay.card + pay.online;
  const labTotal = items.filter(isLab).reduce((s, i) => s + (i.amount || 0), 0);
  const isQr = (mode === "upi_qr" || mode === "rzp_qr") && due > 0;
  // A UPI amount not paid by QR, or a card amount, needs its reference (UTR / card slip number).
  const needsRef = !isQr && (pay.upi > 0 || pay.card > 0);
  const ref = clean(payRef);
  const refOk = !needsRef || !rules.requireUtr || (pay.upi > 0 ? UTR_OK.test(ref) : ref.length >= 4);
  const discOk = disc === 0 || (discountReason.trim().length >= 3 && (admin || disc <= cap));
  const blocked = Boolean(info.dayClosed && !admin);
  const ready = items.length > 0 && items.every((i) => i.label.trim()) && discOk && !blocked;
  const modes: { key: Mode; label: string }[] = [
    { key: "cash", label: "Cash" },
    ...(opts.data?.upiOwn ? [{ key: "upi_qr" as Mode, label: "UPI QR" }] : []),
    ...(opts.data?.razorpayQr ? [{ key: "rzp_qr" as Mode, label: "Razorpay QR" }] : []),
    { key: "upi", label: opts.data?.upiOwn || opts.data?.razorpayQr ? "UPI (other)" : "UPI" },
    { key: "card", label: "Card" },
    { key: "split", label: "Cash + UPI" },
  ];

  function saveEdit() {
    if (!editing || !draft) return;
    const d = draft.find((x) => x.key === editing.key)!;
    const amount = Number(editing.amount.replace(/\D/g, ""));
    if (editing.reason.trim().length < 3) return toast("Write the reason (at least 3 letters)", "error");
    if (!editing.removing && amount === d.amount) {
      const { [editing.key]: _drop, ...rest } = adj;
      setAdj(rest);
    } else setAdj({ ...adj, [editing.key]: editing.removing ? { removed: true, reason: editing.reason.trim() } : { newAmount: amount, reason: editing.reason.trim() } });
    setEditing(null);
  }

  async function collect(collectId?: string) {
    if (!draft) return;
    setBusy(true);
    try {
      const lines = items
        .filter((i) => i.label.trim())
        .map((i) => ({ label: i.label.trim(), amount: Math.round(i.amount || 0), ...(i.source ? { source: i.source } : {}), ...(i.testId ? { testId: i.testId } : {}), ...(i.key ? { key: i.key } : {}) }));
      const r = await post<{ id: string; number: string; labInvoiceId: string | null; labNumber: string | null }>(`/visits/${visit.id}/bill`, {
        items: lines,
        adjustments: Object.entries(adj).map(([key, a]) => ({ key, ...a })),
        discount: disc,
        ...(disc ? { discountReason: discountReason.trim() } : {}),
        ...pay,
        ...(needsRef && ref ? { payRef: ref } : {}),
        ...(refundPrepaid ? { refundPrepaid: true } : {}),
        ...(collectId ? { collectId } : {}),
      });
      setQrOpen(false);
      setCreated({ id: r.id, number: r.number, total, lab: r.labInvoiceId ? { id: r.labInvoiceId, number: r.labNumber!, total: 0 } : null });
      toast(`Bill ${r.number} · ${rupee(due)} collected${online ? ` (+ ${rupee(online)} paid online)` : ""}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  }

  async function completeWithoutBill() {
    if (noBill === null) return setNoBill("");
    try {
      await post(`/visits/${visit.id}/complete`, { force: true, ...(noBill.trim() ? { reason: noBill.trim() } : {}) });
      onDone();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  }

  if (created) {
    const msg = `DSP Neuro Center, Haldwani\nBill ${created.number}\n${visit.patient_name} · ${visit.token}\nTotal paid: ${rupee(created.total)}\nThank you.`;
    return (
      <Sheet open onClose={onDone} title="Bill saved">
        <div className="rounded-3xl bg-ink p-6 text-paper">
          <p className="text-sm text-paper/60">{created.number}</p>
          <p className="num display mt-1 text-5xl">{rupee(created.total)}</p>
          <p className="mt-2 text-paper/70">
            {visit.patient_name} · {visit.token} · visit completed
          </p>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <a href={`/receipt/${created.id}?print=1`} target="_blank" rel="noopener" className="btn btn-primary">
            <Printer size={18} /> Print receipt
          </a>
          <a href={`https://wa.me/${visit.patient_phone}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noopener" className="btn btn-ghost">
            <WhatsappLogo size={18} /> Send on WhatsApp
          </a>
        </div>
        {created.lab && <LabInvoiceActions lab={created.lab} />}
        <button type="button" className="btn btn-ghost mt-2 w-full" onClick={onDone}>
          Done
        </button>
      </Sheet>
    );
  }

  return (
    <Sheet open onClose={onClose} title={`Checkout · ${visit.patient_name}`} wide>
      {!draft ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="space-y-5">
          {blocked && <p className="rounded-2xl bg-ember-soft px-4 py-3 text-sm text-ember-deep">Today's cash is closed. Ask the admin to make this bill, or to reopen the day.</p>}
          {info.cancelledBill && (
            <p className="rounded-2xl bg-amber-soft px-4 py-3 text-sm text-amber">
              Bill {info.cancelledBill.number} for this visit was cancelled{info.cancelledBill.cancelled_reason ? `: ${info.cancelledBill.cancelled_reason}` : ""}. Make the new bill below.
            </p>
          )}
          {(visit.rx_drafts ?? 0) > 0 && (
            <p className="rounded-2xl bg-amber-soft px-4 py-3 text-sm text-amber">
              The doctor has not signed the prescription yet. Ask them to sign before the patient leaves, so it reaches the patient on WhatsApp.
            </p>
          )}
          <div>
            <p className="label">Bill</p>
            <ul className="space-y-2">
              {draft.map((d) => {
                const a = adj[d.key!];
                const open = editing?.key === d.key;
                return (
                  <li key={d.key} className="rounded-2xl bg-paper-2 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <LineIcon item={d} />
                      <span className={`min-w-0 flex-1 text-sm ${a?.removed ? "text-faint line-through" : ""}`}>{d.label}</span>
                      <span className="num shrink-0 text-right text-sm">
                        {a?.newAmount !== undefined && <span className="mr-1.5 text-faint line-through">{rupee(d.amount)}</span>}
                        <span className={a?.removed ? "text-faint line-through" : "font-semibold"}>{rupee(a?.newAmount ?? d.amount)}</span>
                      </span>
                      {!qrOpen &&
                        (a ? (
                          <button type="button" className="grid size-9 shrink-0 place-items-center rounded-xl text-muted hover:bg-rule" onClick={() => { const { [d.key!]: _x, ...rest } = adj; setAdj(rest); }} aria-label="Undo change" title="Undo change">
                            <ArrowCounterClockwise size={16} />
                          </button>
                        ) : (
                          <>
                            <button type="button" className="btn btn-ghost btn-sm shrink-0" onClick={() => setEditing({ key: d.key!, removing: false, amount: String(d.amount), reason: "" })}>
                              <PencilSimple size={14} /> Change
                            </button>
                            <button type="button" className="grid size-9 shrink-0 place-items-center rounded-xl text-muted hover:bg-ember-soft hover:text-ember-deep" onClick={() => setEditing({ key: d.key!, removing: true, amount: String(d.amount), reason: "" })} aria-label="Remove item">
                              <Trash size={16} />
                            </button>
                          </>
                        ))}
                    </div>
                    {a && <p className="mt-1 pl-10 text-xs text-muted">{a.removed ? "Removed" : "Changed"}: {a.reason}</p>}
                    {open && editing && (
                      <div className="mt-2 grid gap-2 rounded-xl bg-card p-3 ring-1 ring-rule sm:grid-cols-[8rem_1fr_auto]">
                        {!editing.removing && (
                          <div className="relative">
                            <span className="absolute top-1/2 left-3 -translate-y-1/2 text-faint">₹</span>
                            <input className="input num !pl-7 text-right" inputMode="numeric" value={editing.amount} onChange={(e) => setEditing({ ...editing, amount: e.target.value.replace(/\D/g, "") })} aria-label="New amount" />
                          </div>
                        )}
                        <input className={`input ${editing.removing ? "sm:col-span-2" : ""}`} placeholder={editing.removing ? "Why remove it? (e.g. test not done)" : "Why change it? (e.g. rate agreed with doctor)"} value={editing.reason} onChange={(e) => setEditing({ ...editing, reason: e.target.value })} aria-label="Reason" />
                        <div className="flex gap-2">
                          <button type="button" className="btn btn-primary btn-sm" onClick={saveEdit}>
                            {editing.removing ? "Remove" : "Save"}
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
                            Back
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
              {extras.map((it, i) => (
                <li key={`x${i}`} className="flex items-center gap-2">
                  <LineIcon item={it} />
                  {it.testId ? (
                    <span className="min-w-0 flex-1 text-sm">{it.label}</span>
                  ) : (
                    <input className="input flex-1" disabled={qrOpen} value={it.label} placeholder="Item (e.g. dressing, certificate)" onChange={(e) => setExtras(extras.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label="Item" />
                  )}
                  <div className="relative w-32 shrink-0">
                    <span className="absolute top-1/2 left-3 -translate-y-1/2 text-faint">₹</span>
                    <input className="input num !pl-7 text-right" disabled={qrOpen} inputMode="numeric" value={it.amount || ""} placeholder="0" onChange={(e) => setExtras(extras.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value.replace(/\D/g, "")) } : x)))} aria-label="Amount" />
                  </div>
                  <button type="button" disabled={qrOpen} className="grid size-11 shrink-0 place-items-center rounded-xl text-muted hover:bg-ember-soft hover:text-ember-deep" onClick={() => setExtras(extras.filter((_, j) => j !== i))} aria-label="Remove item">
                    <Trash size={18} />
                  </button>
                </li>
              ))}
            </ul>
            {!qrOpen && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExtras([...extras, { label: "", amount: 0 }])}>
                  <Plus size={14} /> Add item
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAddingTest(!addingTest)} aria-pressed={addingTest}>
                  <Flask size={14} /> Add test (Lotus)
                </button>
              </div>
            )}
            {addingTest && !qrOpen && (
              <div className="mt-2">
                <TestSearch inputClass="input" placeholder="Type a test name" onPick={(t) => setExtras([...extras, { label: t.name, amount: t.suggested ?? 0, source: "test", testId: t.id }])} />
              </div>
            )}
            <p className="mt-2 text-xs text-faint">
              Charges from the visit are fixed; use Change or the bin to correct one, with a reason. <Flask size={12} weight="fill" className="inline text-sky" /> lines go on a separate Lotus Diagnostic bill. <Pill size={12} weight="fill" className="inline text-sage" /> lines are Daksh Medical Store's.
            </p>
          </div>

          <div className="num space-y-1.5 rounded-2xl bg-paper-2 p-4 text-sm">
            <p className="flex justify-between">
              <span>Subtotal</span>
              <span>{rupee(subtotal)}</span>
            </p>
            <p className="flex items-center justify-between gap-3">
              <span>Discount</span>
              <input className="input num !min-h-9 w-28 text-right" inputMode="numeric" placeholder="0" value={discount} disabled={qrOpen} onChange={(e) => setDiscount(e.target.value.replace(/\D/g, ""))} aria-label="Discount" />
            </p>
            {disc > 0 && (
              <>
                <input className="input !min-h-9" placeholder="Reason for the discount (required)" value={discountReason} disabled={qrOpen} onChange={(e) => setDiscountReason(e.target.value)} aria-label="Discount reason" />
                <p className={`text-xs ${!admin && disc > cap ? "text-ember-deep" : "text-faint"}`}>
                  Medicines are not discounted here. Up to {rules.discountCapPct}% ({rupee(cap)}){!admin && disc > cap ? ": more needs the admin" : admin ? "; you can give more as admin" : ""}.
                </p>
              </>
            )}
            <p className="flex justify-between border-t border-rule pt-2 text-lg font-semibold">
              <span>Total</span>
              <span>{rupee(total)}</span>
            </p>
            {labTotal > 0 && (
              <p className="flex justify-between text-xs text-muted">
                <span>Of which Lotus Diagnostic (before discount)</span>
                <span>{rupee(labTotal)}</span>
              </p>
            )}
            {prepaid > 0 && (
              <>
                <p className={`flex justify-between ${refundPrepaid ? "text-faint line-through" : "text-sage"}`}>
                  <span>Paid online (Razorpay)</span>
                  <span>− {rupee(Math.min(prepaid, total))}</span>
                </p>
                <p className="flex justify-between border-t border-rule pt-2 text-lg font-semibold">
                  <span>To collect now</span>
                  <span>{rupee(due)}</span>
                </p>
                {prepaid > total && !refundPrepaid && <p className="text-xs text-ember-deep">Patient paid {rupee(prepaid)} online, more than this bill. The difference shows in Reports → Unbilled visits for a refund.</p>}
                {admin && (
                  <label className="flex items-center gap-2 text-xs text-muted">
                    <input type="checkbox" checked={refundPrepaid} disabled={qrOpen} onChange={(e) => setRefundPrepaid(e.target.checked)} /> Don't use the online payment; mark it for refund (admin)
                  </label>
                )}
              </>
            )}
          </div>

          {due > 0 && (
            <div>
              <p className="label">Paid by</p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {modes.map((m) => (
                  <button key={m.key} type="button" disabled={qrOpen && mode !== m.key} aria-pressed={mode === m.key} onClick={() => setMode(m.key)} className={`btn !px-2 ${mode === m.key ? "btn-primary" : "btn-ghost"}`}>
                    {(m.key === "upi_qr" || m.key === "rzp_qr") && <QrCode size={16} />}
                    {m.label}
                  </button>
                ))}
              </div>
              {opts.data && !opts.data.upiOwn && !opts.data.razorpayQr && <p className="mt-2 text-xs text-faint">To show a UPI QR with the amount, add the clinic's UPI ID in Settings → Payments.</p>}
              {isQr && qrOpen && !paidQr && (
                <div className="mt-3">
                  <QrCollect
                    purpose="visit"
                    refId={visit.id}
                    amount={due}
                    method={mode === "upi_qr" ? "upi_own" : "razorpay_qr"}
                    upiId={opts.data?.upiId}
                    requireUtr={opts.data?.requireUtr ?? rules.requireUtr}
                    note={`${visit.token} ${visit.patient_name}`}
                    onPaid={(id) => (setPaidQr(id), collect(id))}
                    onCancel={() => setQrOpen(false)}
                  />
                </div>
              )}
              {mode === "split" && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {(["cash", "upi"] as const).map((k) => (
                    <label key={k} className="block">
                      <span className="label">{k === "cash" ? "Cash" : "UPI"}</span>
                      <input className="input num" inputMode="numeric" value={split[k]} onChange={(e) => setSplit({ ...split, [k]: e.target.value.replace(/\D/g, "") })} />
                    </label>
                  ))}
                  {paid !== total && <p className="col-span-2 text-sm text-ember-deep">Cash + UPI = {rupee(paid - online)}, needs to be {rupee(due)}</p>}
                </div>
              )}
              {needsRef && (
                <label className="mt-3 block">
                  <span className="label">{pay.upi > 0 ? "UPI reference (UTR)" : "Card slip number"}</span>
                  <input
                    className="input num"
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value.slice(0, 40))}
                    placeholder={pay.upi > 0 ? "UTR from the patient's app, at least the last 6 digits" : "Approval code on the card slip"}
                    aria-label={pay.upi > 0 ? "UTR" : "Card slip number"}
                  />
                  {!refOk && payRef && <span className="mt-1 block text-xs text-ember-deep">{pay.upi > 0 ? "At least 6 letters or digits" : "At least 4 characters"}</span>}
                </label>
              )}
            </div>
          )}

          {noBill !== null && (
            <div className="rounded-2xl bg-amber-soft p-3 text-sm">
              <p className="text-amber">Complete the visit without a bill? Use this only when nothing is charged. If there are charges, only the admin can do this, with a reason.</p>
              <div className="mt-2 flex gap-2">
                <input className="input flex-1" placeholder="Reason" value={noBill} onChange={(e) => setNoBill(e.target.value)} aria-label="Reason for no bill" />
                <button type="button" className="btn btn-primary btn-sm" onClick={completeWithoutBill}>
                  Complete
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNoBill(null)}>
                  Back
                </button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-2 border-t border-rule pt-4">
            <button type="button" className="btn btn-ghost btn-sm" disabled={noBill !== null} onClick={completeWithoutBill}>
              Complete without bill
            </button>
            {paidQr ? (
              <button type="button" className="btn btn-ember h-12 px-6" disabled={busy || blocked} onClick={() => collect(paidQr)}>
                {busy ? "Saving…" : `Payment received · save bill`}
              </button>
            ) : isQr ? (
              !qrOpen && (
                <button type="button" className="btn btn-ember h-12 px-6" disabled={busy || !ready || editing !== null} onClick={() => setQrOpen(true)}>
                  <QrCode size={18} /> Show QR for {rupee(due)}
                </button>
              )
            ) : (
              <button type="button" className="btn btn-ember h-12 px-6" disabled={busy || paid !== total || !ready || !refOk || editing !== null} onClick={() => collect()}>
                {busy ? "Saving…" : due > 0 ? `Collect ${rupee(due)} & complete` : "Save bill & complete"}
              </button>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}

function LineIcon({ item }: { item: Item }) {
  if (isLab(item))
    return (
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-sky-soft text-sky" title="Lotus Diagnostic">
        <Flask size={16} weight="fill" />
      </span>
    );
  if (isPharmacy(item))
    return (
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-sage-soft text-sage" title="Daksh Medical Store">
        <Pill size={16} weight="fill" />
      </span>
    );
  return <span className="size-8 shrink-0" />;
}

/** Print and WhatsApp buttons for the Lotus Diagnostic bill made with the visit bill. */
export function LabInvoiceActions({ lab }: { lab: LabRef }) {
  const [wa, setWa] = useState<string | null>(null);
  useEffect(() => {
    get<{ waUrl: string }>(`/lab-invoices/${lab.id}/share`)
      .then((r) => setWa(r.waUrl))
      .catch(() => {});
  }, [lab.id]);
  return (
    <div className="mt-4 rounded-3xl bg-sky-soft p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-sky">
        <Flask size={16} weight="fill" /> Lotus Diagnostic bill {lab.number}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <a href={`/lab-invoice/${lab.id}?print=1`} target="_blank" rel="noopener" className="btn btn-primary">
          <Printer size={18} /> Print
        </a>
        <a href={wa ?? undefined} aria-disabled={!wa} target="_blank" rel="noopener" className={`btn btn-ghost bg-card ${wa ? "" : "pointer-events-none opacity-50"}`}>
          <WhatsappLogo size={18} /> WhatsApp
        </a>
      </div>
    </div>
  );
}
