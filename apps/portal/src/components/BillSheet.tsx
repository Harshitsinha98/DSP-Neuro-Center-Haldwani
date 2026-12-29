import { Flask, Plus, Printer, QrCode, Trash, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { get, post } from "../lib/api";
import type { Visit } from "../lib/workflow";
import { QrCollect, usePayOptions } from "./QrCollect";
import { TestSearch } from "./TestPicker";
import { Sheet, Skeleton, useToast } from "./ui";

type Item = { label: string; amount: number; source?: string; testId?: string };
type Mode = "cash" | "upi_qr" | "rzp_qr" | "upi" | "card" | "split";
type LabRef = { id: string; number: string; total: number };
/** Lines billed by Lotus Diagnostic (lab and imaging). */
const isLab = (i: Item) => i.source === "test" || i.source === "lab";

const rupee = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** Checkout: one bill for consultation + tests + pharmacy, then complete the visit. */
export default function BillSheet({ visit, onClose, onDone }: { visit: Visit; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [items, setItems] = useState<Item[] | null>(null);
  const [discount, setDiscount] = useState("");
  const [mode, setMode] = useState<Mode>("cash");
  const [split, setSplit] = useState({ cash: "", upi: "" });
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ id: string; number: string; total: number; lab?: LabRef | null } | null>(null);
  const [prepaid, setPrepaid] = useState(0);
  const [qrOpen, setQrOpen] = useState(false);
  // A QR payment already received; kept so the bill can be saved again if saving failed.
  const [paidQr, setPaidQr] = useState<string | null>(null);
  const [addingTest, setAddingTest] = useState(false);
  const opts = usePayOptions();

  useEffect(() => {
    get<{ items?: Item[]; prepaid?: number; existing?: { id: string; number: string; total: number } }>(`/visits/${visit.id}/bill-draft`)
      .then(async (r) => {
        setPrepaid(r.prepaid ?? 0);
        if (r.existing) {
          const b = await get<{ labInvoice: LabRef | null }>(`/bills/${r.existing.id}`).catch(() => ({ labInvoice: null }));
          setCreated({ ...r.existing, lab: b.labInvoice });
        } else setItems(r.items ?? []);
      })
      .catch((e) => toast(e.message, "error"));
  }, [visit.id]);

  const subtotal = (items ?? []).reduce((s, i) => s + (i.amount || 0), 0);
  const disc = Math.min(Number(discount) || 0, subtotal);
  const total = subtotal - disc;
  // Money already paid online (Razorpay) counts first; the rest is collected at the desk.
  const online = Math.min(prepaid, total);
  const due = total - online;
  const pay =
    mode === "split"
      ? { cash: Number(split.cash) || 0, upi: Number(split.upi) || 0, card: 0, online }
      : { cash: mode === "cash" ? due : 0, upi: mode === "upi" || mode === "upi_qr" || mode === "rzp_qr" ? due : 0, card: mode === "card" ? due : 0, online };
  const paid = pay.cash + pay.upi + pay.card + pay.online;
  const labTotal = (items ?? []).filter(isLab).reduce((s, i) => s + (i.amount || 0), 0);
  const isQr = (mode === "upi_qr" || mode === "rzp_qr") && due > 0;
  const modes: { key: Mode; label: string }[] = [
    { key: "cash", label: "Cash" },
    ...(opts.data?.upiOwn ? [{ key: "upi_qr" as Mode, label: "UPI QR" }] : []),
    ...(opts.data?.razorpayQr ? [{ key: "rzp_qr" as Mode, label: "Razorpay QR" }] : []),
    { key: "upi", label: opts.data?.upiOwn || opts.data?.razorpayQr ? "UPI (other)" : "UPI" },
    { key: "card", label: "Card" },
    { key: "split", label: "Cash + UPI" },
  ];

  async function collect(collectId?: string) {
    if (!items) return;
    setBusy(true);
    try {
      const clean = items
        .filter((i) => i.label.trim())
        .map((i) => ({ label: i.label.trim(), amount: Math.round(i.amount || 0), ...(i.source ? { source: i.source } : {}), ...(i.testId ? { testId: i.testId } : {}) }));
      const r = await post<{ id: string; number: string; labInvoiceId: string | null; labNumber: string | null }>(`/visits/${visit.id}/bill`, { items: clean, discount: disc, ...pay, ...(collectId ? { collectId } : {}) });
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
    if (!confirm("Complete the visit without a bill? Use this only when nothing is charged.")) return;
    try {
      await post(`/visits/${visit.id}/complete`, { force: true });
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
      {!items ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="space-y-5">
          {(visit.rx_drafts ?? 0) > 0 && (
            <p className="rounded-2xl bg-amber-soft px-4 py-3 text-sm text-amber">
              The doctor has not signed the prescription yet. Ask them to sign before the patient leaves, so it reaches the patient on WhatsApp.
            </p>
          )}
          <div>
            <p className="label">Bill</p>
            <ul className="space-y-2">
              {items.map((it, i) => (
                <li key={i} className="flex items-center gap-2">
                  {isLab(it) && (
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-sky-soft text-sky" title="Lotus Diagnostic">
                      <Flask size={16} weight="fill" />
                    </span>
                  )}
                  <input className="input flex-1" disabled={qrOpen} value={it.label} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label="Item" />
                  <div className="relative w-32 shrink-0">
                    <span className="absolute top-1/2 left-3 -translate-y-1/2 text-faint">₹</span>
                    <input className="input num !pl-7 text-right" disabled={qrOpen} inputMode="numeric" value={it.amount || ""} placeholder="0" onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value.replace(/\D/g, "")) } : x)))} aria-label="Amount" />
                  </div>
                  <button type="button" disabled={qrOpen} className="grid size-11 shrink-0 place-items-center rounded-xl text-muted hover:bg-ember-soft hover:text-ember-deep" onClick={() => setItems(items.filter((_, j) => j !== i))} aria-label="Remove item">
                    <Trash size={18} />
                  </button>
                </li>
              ))}
            </ul>
            {!qrOpen && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setItems([...items, { label: "", amount: 0 }])}>
                  <Plus size={14} /> Add item
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAddingTest(!addingTest)} aria-pressed={addingTest}>
                  <Flask size={14} /> Add test (Lotus)
                </button>
              </div>
            )}
            {addingTest && !qrOpen && (
              <div className="mt-2">
                <TestSearch inputClass="input" placeholder="Type a test name" onPick={(t) => setItems([...items, { label: t.name, amount: t.suggested ?? 0, source: "test", testId: t.id }])} />
              </div>
            )}
            <p className="mt-2 text-xs text-faint">
              <Flask size={12} weight="fill" className="inline text-sky" /> lines go on a separate Lotus Diagnostic bill, made together with this one. Remove a line if that department collects its own money.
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
                <p className="flex justify-between text-sage">
                  <span>Paid online (Razorpay)</span>
                  <span>− {rupee(online)}</span>
                </p>
                <p className="flex justify-between border-t border-rule pt-2 text-lg font-semibold">
                  <span>To collect now</span>
                  <span>{rupee(due)}</span>
                </p>
                {prepaid > total && <p className="text-xs text-ember-deep">Patient paid {rupee(prepaid)} online, more than this bill. Refund the difference from Reports.</p>}
              </>
            )}
          </div>

          {due > 0 && <div>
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
          </div>}

          <div className="flex flex-wrap justify-between gap-2 border-t border-rule pt-4">
            <button type="button" className="btn btn-ghost btn-sm" onClick={completeWithoutBill}>
              Complete without bill
            </button>
            {paidQr ? (
              <button type="button" className="btn btn-ember h-12 px-6" disabled={busy} onClick={() => collect(paidQr)}>
                {busy ? "Saving…" : `Payment received · save bill`}
              </button>
            ) : isQr ? (
              !qrOpen && (
                <button type="button" className="btn btn-ember h-12 px-6" disabled={busy || items.length === 0 || items.some((i) => !i.label.trim())} onClick={() => setQrOpen(true)}>
                  <QrCode size={18} /> Show QR for {rupee(due)}
                </button>
              )
            ) : (
              <button type="button" className="btn btn-ember h-12 px-6" disabled={busy || paid !== total || items.length === 0} onClick={() => collect()}>
                {busy ? "Saving…" : due > 0 ? `Collect ${rupee(due)} & complete` : "Save bill & complete"}
              </button>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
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
