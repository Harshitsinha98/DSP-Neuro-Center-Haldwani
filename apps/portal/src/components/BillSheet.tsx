import { Plus, Printer, Trash, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { get, post } from "../lib/api";
import type { Visit } from "../lib/workflow";
import { Sheet, Skeleton, useToast } from "./ui";

type Item = { label: string; amount: number; source?: string };
type Mode = "cash" | "upi" | "card" | "split";

const rupee = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** Checkout: one bill for consultation + tests + pharmacy, then complete the visit. */
export default function BillSheet({ visit, onClose, onDone }: { visit: Visit; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [items, setItems] = useState<Item[] | null>(null);
  const [discount, setDiscount] = useState("");
  const [mode, setMode] = useState<Mode>("cash");
  const [split, setSplit] = useState({ cash: "", upi: "" });
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ id: string; number: string; total: number } | null>(null);
  const [prepaid, setPrepaid] = useState(0);

  useEffect(() => {
    get<{ items?: Item[]; prepaid?: number; existing?: { id: string; number: string; total: number } }>(`/visits/${visit.id}/bill-draft`)
      .then((r) => {
        setPrepaid(r.prepaid ?? 0);
        if (r.existing) setCreated(r.existing);
        else setItems(r.items ?? []);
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
      : { cash: mode === "cash" ? due : 0, upi: mode === "upi" ? due : 0, card: mode === "card" ? due : 0, online };
  const paid = pay.cash + pay.upi + pay.card + pay.online;

  async function collect() {
    if (!items) return;
    setBusy(true);
    try {
      const clean = items.filter((i) => i.label.trim()).map((i) => ({ label: i.label.trim(), amount: Math.round(i.amount || 0) }));
      const r = await post<{ id: string; number: string }>(`/visits/${visit.id}/bill`, { items: clean, discount: disc, ...pay });
      setCreated({ ...r, total });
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
                <li key={i} className="flex gap-2">
                  <input className="input flex-1" value={it.label} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label="Item" />
                  <div className="relative w-32 shrink-0">
                    <span className="absolute top-1/2 left-3 -translate-y-1/2 text-faint">₹</span>
                    <input className="input num !pl-7 text-right" inputMode="numeric" value={it.amount || ""} placeholder="0" onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value.replace(/\D/g, "")) } : x)))} aria-label="Amount" />
                  </div>
                  <button type="button" className="grid size-11 shrink-0 place-items-center rounded-xl text-muted hover:bg-ember-soft hover:text-ember-deep" onClick={() => setItems(items.filter((_, j) => j !== i))} aria-label="Remove item">
                    <Trash size={18} />
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="btn btn-ghost btn-sm mt-2" onClick={() => setItems([...items, { label: "", amount: 0 }])}>
              <Plus size={14} /> Add item
            </button>
            <p className="mt-2 text-xs text-faint">Remove a line if that department collects its own money (for example a separate medical store).</p>
          </div>

          <div className="num space-y-1.5 rounded-2xl bg-paper-2 p-4 text-sm">
            <p className="flex justify-between">
              <span>Subtotal</span>
              <span>{rupee(subtotal)}</span>
            </p>
            <p className="flex items-center justify-between gap-3">
              <span>Discount</span>
              <input className="input num !min-h-9 w-28 text-right" inputMode="numeric" placeholder="0" value={discount} onChange={(e) => setDiscount(e.target.value.replace(/\D/g, ""))} aria-label="Discount" />
            </p>
            <p className="flex justify-between border-t border-rule pt-2 text-lg font-semibold">
              <span>Total</span>
              <span>{rupee(total)}</span>
            </p>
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
            <div className="grid grid-cols-4 gap-2">
              {(["cash", "upi", "card", "split"] as Mode[]).map((m) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`btn ${mode === m ? "btn-primary" : "btn-ghost"}`}>
                  {m === "upi" ? "UPI" : m === "split" ? "Cash + UPI" : m[0]!.toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>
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
            <button type="button" className="btn btn-ember h-12 px-6" disabled={busy || paid !== total || items.length === 0} onClick={collect}>
              {busy ? "Saving…" : due > 0 ? `Collect ${rupee(due)} & complete` : "Save bill & complete"}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
