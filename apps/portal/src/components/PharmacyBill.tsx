/**
 * Pharmacy bill maker. From a visit it starts with the doctors' prescriptions
 * (medicines matched to stock, quantity worked out from dose × days); for a
 * walk-in it starts empty. Batches are picked automatically (first expiry
 * first) by the server.
 */
import { MagnifyingGlass, Plus, Printer, QrCode, Trash, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";
import { QrCollect, usePayOptions } from "./QrCollect";
import { Field, Hi, Sheet, Skeleton, useAsync, useToast } from "./ui";

export type PhItem = { id: string; name: string; generic: string; strength: string; form: string; packSize: number; unit: string; hsn: string; gstRate: number; mrp: number | null; schedule: string; stock: number; nextExpiry: string | null; reorderLevel: number; manufacturer: string; rack: string; active: boolean };
type Draft = {
  patient: { id: string; name: string; phone: string | null; uid: string };
  doctorName: string | null;
  prescriptions: { id: string; number: string; doctorName: string }[];
  lines: { prescriptionId: string; doctorName: string; medicine: { name: string; dose: string; timing: string; duration: string }; item: PhItem | null; qty: number | null }[];
  task: { id: string; status: string } | null;
  existing: { id: string; number: string; total: number; pay_mode?: string }[];
  /** Whether the amount can still go on the visit bill (not billed yet, pharmacy task open). */
  checkout?: { allowed: boolean; reason?: string };
};
type PhSettings = { taxMode: "regular" | "composition" | "unregistered"; rules: { pharmacyDiscountCapPct: number; returnDays: number } };
/** Store GST mode and the discount cap, for the bill sheet's hints. */
export const usePhSettings = () => useAsync(() => get<PhSettings>("/pharmacy/settings"), []);
type Line = { key: string; item: PhItem; qty: number; discountPct: number; from?: string };

export const rupee = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const est = (l: Line) => ((l.item.mrp ?? 0) / l.item.packSize) * l.qty * (1 - l.discountPct / 100);

export function ItemSearch({ onPick, placeholder = "Search medicine by brand or salt", autoFocus = false }: { onPick: (i: PhItem) => void; placeholder?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<PhItem[]>([]);
  const [hi, setHi] = useState(0);
  useEffect(() => {
    if (q.trim().length < 2) return setList([]);
    const t = setTimeout(() => get<{ items: PhItem[] }>(`/pharmacy/items/search?q=${encodeURIComponent(q.trim())}`).then((r) => (setList(r.items), setHi(0))).catch(() => {}), 180);
    return () => clearTimeout(t);
  }, [q]);
  const pick = (i?: PhItem) => {
    if (!i) return;
    onPick(i);
    setQ("");
    setList([]);
  };
  return (
    <div className="relative">
      <MagnifyingGlass size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
      <input
        className="input !pl-9"
        placeholder={placeholder}
        value={q}
        autoFocus={autoFocus}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(h + 1, list.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
          else if (e.key === "Enter") (e.preventDefault(), pick(list[hi]));
        }}
        onBlur={() => setTimeout(() => setList([]), 150)}
        role="combobox"
        aria-expanded={list.length > 0}
      />
      {list.length > 0 && (
        <ul className="absolute inset-x-0 z-30 mt-1 max-h-72 overflow-auto rounded-xl bg-card p-1 shadow-xl ring-1 ring-black/10">
          {list.map((i, n) => (
            <li key={i.id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)} className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm ${n === hi ? "bg-paper-2" : ""}`}>
                <span>
                  <b>{i.name}</b> {i.strength && <span className="text-muted">{i.strength}</span>}
                  <span className="block text-xs text-muted">{[i.generic, i.form, i.schedule && `Sch ${i.schedule}`].filter(Boolean).join(" · ")}</span>
                </span>
                <span className={`chip num shrink-0 ${i.stock > 0 ? "bg-sage-soft text-sage" : "bg-ember-soft text-ember-deep"}`}>{i.stock > 0 ? `${i.stock} ${i.unit}` : "out"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function BillMaker({ appointmentId, onClose, onDone }: { appointmentId?: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [missing, setMissing] = useState<Draft["lines"]>([]);
  const [customer, setCustomer] = useState({ name: "", phone: "", doctor: "" });
  // Cash until the draft says the visit bill can still take the medicines.
  const [payMode, setPayMode] = useState<"checkout" | "cash" | "upi_qr" | "rzp_qr" | "upi" | "card">("cash");
  const [busy, setBusy] = useState(false);
  // One key per sheet: a double tap or a retry after a timeout returns the same bill, not a second one.
  const [clientKey] = useState(() => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`));
  const { user } = useAuth();
  const settings = usePhSettings();
  const cap = settings.data?.rules.pharmacyDiscountCapPct ?? 20;
  const capFor = user?.role === "admin" ? 100 : cap;
  const taxed = settings.data ? settings.data.taxMode === "regular" : true;
  const canCheckout = Boolean(appointmentId && draft?.checkout?.allowed);
  const opts = usePayOptions("pharmacy"); // Daksh's own UPI ID when set
  // Exact bill total from the server while the QR is on screen; lines are locked meanwhile.
  const [qrAmount, setQrAmount] = useState<number | null>(null);
  const [paidQr, setPaidQr] = useState<string | null>(null);
  const isQr = payMode === "upi_qr" || payMode === "rzp_qr";
  const [done, setDone] = useState<{ id: string; number: string; total: number } | null>(null);

  useEffect(() => {
    if (!appointmentId) return;
    get<Draft>(`/pharmacy/visits/${appointmentId}/draft`)
      .then((d) => {
        setDraft(d);
        if (d.checkout?.allowed) setPayMode("checkout");
        setCustomer({ name: d.patient.name, phone: d.patient.phone ? d.patient.phone.replace(/^91/, "") : "", doctor: d.doctorName ?? "" });
        setLines(d.lines.filter((l) => l.item).map((l, i) => ({ key: `${i}`, item: l.item!, qty: l.qty ?? l.item!.packSize, discountPct: 0, from: `${l.medicine.name} · ${[l.medicine.dose, l.medicine.duration].filter(Boolean).join(" × ")}` })));
        setMissing(d.lines.filter((l) => !l.item));
      })
      .catch((e) => toast(e.message, "error"));
  }, [appointmentId]);

  const total = useMemo(() => Math.round(lines.reduce((s, l) => s + est(l), 0)), [lines]);
  const short = lines.filter((l) => l.qty > l.item.stock);
  const needsDoctor = lines.some((l) => l.item.schedule === "H1") && !customer.doctor.trim() && !draft?.prescriptions.length;

  const saleBody = () => ({
    appointmentId,
    taskId: draft?.task && ["pending", "in_progress"].includes(draft.task.status) ? draft.task.id : undefined,
    customerName: customer.name.trim(),
    customerPhone: customer.phone.trim() || undefined,
    doctorName: customer.doctor.trim() || undefined,
    prescriptionIds: draft?.prescriptions.map((p) => p.id) ?? [],
    payMode: isQr ? ("upi" as const) : payMode,
    clientKey,
    lines: lines.map((l) => ({ itemId: l.item.id, qty: l.qty, discountPct: l.discountPct })),
  });

  async function showQr() {
    setBusy(true);
    try {
      const q = await post<{ total: number }>("/pharmacy/sales/quote", saleBody());
      setQrAmount(q.total);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  }

  async function save(collectId?: string) {
    setBusy(true);
    try {
      const r = await post<{ id: string; number: string; total: number; repeated?: boolean }>("/pharmacy/sales", { ...saleBody(), ...(collectId ? { collectId } : {}) });
      setDone(r);
      toast(r.repeated ? `Bill ${r.number} was already saved` : `Bill ${r.number} · ${rupee(r.total)}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Reception billed the visit meanwhile: take the money here instead.
      if (payMode === "checkout" && /collect at the pharmacy/.test(msg)) {
        setDraft((d) => (d ? { ...d, checkout: { allowed: false, reason: msg } } : d));
        setPayMode("cash");
      }
      toast(msg, "error");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Sheet open onClose={onDone} title="Bill saved">
        <div className="rounded-3xl bg-ink p-6 text-paper">
          <p className="num text-sm text-paper/60">{done.number}</p>
          <p className="num display mt-1 text-5xl">{rupee(done.total)}</p>
          <p className="mt-2 text-paper/70">{payMode === "checkout" ? "Added to the visit bill at reception" : isQr ? "Received by UPI QR" : `Collected by ${payMode.toUpperCase()}`}</p>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <a href={`/pharmacy/bill/${done.id}?print=1`} target="_blank" rel="noopener" className="btn btn-primary">
            <Printer size={18} /> Print bill
          </a>
          <button type="button" className="btn btn-ghost" onClick={() => get<{ waUrl: string }>(`/pharmacy/sales/${done.id}/share`).then((r) => window.open(r.waUrl, "_blank", "noopener"))}>
            <WhatsappLogo size={18} /> WhatsApp
          </button>
        </div>
        <button type="button" className="btn btn-ghost mt-2 w-full" onClick={onDone}>
          Done
        </button>
      </Sheet>
    );
  }

  return (
    <Sheet open onClose={onClose} title={appointmentId ? `Medicines · ${draft?.patient.name ?? ""}` : "New counter bill"} wide>
      {appointmentId && !draft ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-5">
          {draft?.existing.length ? <p className="rounded-2xl bg-amber-soft px-4 py-3 text-sm text-amber">This visit already has bill {draft.existing.map((e) => e.number).join(", ")}. A new bill adds more medicines.</p> : null}
          {draft && (
            <p className="text-sm text-muted">
              From {draft.prescriptions.map((p) => `${p.number} (${p.doctorName})`).join(", ") || "no signed prescription"} · {draft.patient.uid}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Patient / customer">
              <input className="input" value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} />
            </Field>
            <Field label="Mobile (for WhatsApp)">
              <input className="input num" inputMode="tel" value={customer.phone} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} />
            </Field>
            <Field label="Doctor" hint={needsDoctor ? "Needed for Schedule H1 medicines" : undefined}>
              <input className="input" value={customer.doctor} onChange={(e) => setCustomer({ ...customer, doctor: e.target.value })} />
            </Field>
          </div>

          <fieldset disabled={qrAmount != null} className="min-w-0">
            <p className="label">Medicines</p>
            <ul className="space-y-2">
              {lines.map((l, i) => (
                <li key={l.key} className="grid grid-cols-[1fr_6rem_5rem_6rem_2.5rem] items-center gap-2 rounded-2xl bg-card p-3 ring-1 ring-rule">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">
                      {l.item.name} {l.item.strength}
                      {l.item.schedule && <span className="chip ml-1.5 bg-ember-soft text-ember-deep">Sch {l.item.schedule}</span>}
                    </span>
                    <span className="block truncate text-xs text-muted">{l.from ?? l.item.generic}</span>
                    <span className={`block text-xs ${l.qty > l.item.stock ? "font-semibold text-ember-deep" : "text-faint"}`}>
                      Stock {l.item.stock} {l.item.unit}
                      {l.item.packSize > 1 ? ` · ${l.item.packSize}/${l.item.form === "tablet" || l.item.form === "capsule" ? "strip" : "pack"}` : ""}
                    </span>
                  </span>
                  <label>
                    <span className="sr-only">Quantity</span>
                    <input className="input num !min-h-10 text-right" inputMode="numeric" value={l.qty || ""} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value.replace(/\D/g, "")) } : x)))} />
                    <span className="block text-center text-xs text-faint">{l.item.unit}</span>
                  </label>
                  <label>
                    <span className="sr-only">Discount %</span>
                    <input className="input num !min-h-10 text-right" inputMode="decimal" placeholder="0" value={l.discountPct || ""} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, discountPct: Math.min(capFor, Number(e.target.value.replace(/[^\d.]/g, "")) || 0) } : x)))} />
                    <span className="block text-center text-xs text-faint">{capFor < 100 ? `disc % (max ${capFor})` : "disc %"}</span>
                  </label>
                  <span className="num text-right font-semibold">{l.item.mrp ? rupee(Math.round(est(l) * 100) / 100) : "—"}</span>
                  <button type="button" className="grid size-10 place-items-center rounded-xl text-muted hover:bg-ember-soft hover:text-ember-deep" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={`Remove ${l.item.name}`}>
                    <Trash size={16} />
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-2">
              <ItemSearch onPick={(item) => setLines([...lines, { key: `${Date.now()}`, item, qty: item.form === "tablet" || item.form === "capsule" ? item.packSize : 1, discountPct: 0 }])} placeholder="+ Add medicine (brand or salt)" />
            </div>
            {missing.length > 0 && (
              <div className="mt-3 rounded-2xl bg-paper-2 p-3 text-sm">
                <p className="font-semibold">Not found in stock list</p>
                <ul className="mt-1 space-y-1">
                  {missing.map((m, i) => (
                    <li key={i} className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {m.medicine.name} <span className="text-muted">{[m.medicine.dose, m.medicine.duration].filter(Boolean).join(" × ")}</span>
                      </span>
                      <span className="text-xs text-faint">Patient buys outside, or add a similar medicine above</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </fieldset>

          <div>
            <p className="label">Payment</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {(
                [
                  ...(canCheckout ? (["checkout"] as const) : []),
                  "cash",
                  ...(opts.data?.upiOwn ? (["upi_qr"] as const) : []),
                  ...(opts.data?.razorpayQr ? (["rzp_qr"] as const) : []),
                  "upi",
                  "card",
                ] as const
              ).map((m) => (
                <button key={m} type="button" disabled={qrAmount != null && payMode !== m} aria-pressed={payMode === m} onClick={() => setPayMode(m)} className={`btn ${payMode === m ? "btn-primary" : "btn-ghost"}`}>
                  {(m === "upi_qr" || m === "rzp_qr") && <QrCode size={16} />}
                  {m === "checkout" ? "Add to visit bill" : m === "upi_qr" ? "UPI QR" : m === "rzp_qr" ? "Razorpay QR" : m === "upi" && (opts.data?.upiOwn || opts.data?.razorpayQr) ? "UPI (other)" : m.toUpperCase()}
                </button>
              ))}
            </div>
            {payMode === "checkout" && <p className="mt-1 text-xs text-faint">Patient pays at reception together with the consultation and tests.</p>}
            {appointmentId && draft && !canCheckout && <p className="mt-1 text-xs font-semibold text-amber">{draft.checkout?.reason ?? "Collect at the pharmacy"}</p>}
            {isQr && qrAmount != null && !paidQr && (
              <div className="mt-3">
                <QrCollect
                  purpose="pharmacy"
                  amount={qrAmount}
                  method={payMode === "upi_qr" ? "upi_own" : "razorpay_qr"}
                  upiId={opts.data?.upiId}
                  note={`Pharmacy ${customer.name}`}
                  onPaid={(id) => (setPaidQr(id), save(id))}
                  onCancel={() => setQrAmount(null)}
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-4">
            <p className="num text-sm text-muted">
              About <b className="text-2xl text-ink">{rupee(total)}</b>
              {taxed ? " incl. GST" : ""}
              {short.length > 0 && <span className="ml-2 font-semibold text-ember-deep">· not enough stock for {short.map((l) => l.item.name).join(", ")}</span>}
            </p>
            {paidQr ? (
              <button type="button" className="btn btn-ember h-12 px-6" disabled={busy} onClick={() => save(paidQr)}>
                {busy ? "Saving…" : "Payment received · save bill"}
                {!busy && <Hi>बिल सेव</Hi>}
              </button>
            ) : isQr ? (
              qrAmount == null && (
                <button type="button" className="btn btn-ember h-12 px-6" disabled={busy || !lines.length || short.length > 0 || lines.some((l) => !l.qty) || customer.name.trim().length < 2 || needsDoctor} onClick={showQr}>
                  <QrCode size={18} /> {busy ? "Working…" : "Show QR"}
                {!busy && <Hi>QR दिखाएँ</Hi>}
                </button>
              )
            ) : (
              <button type="button" className="btn btn-ember h-12 px-6" disabled={busy || !lines.length || short.length > 0 || lines.some((l) => !l.qty) || customer.name.trim().length < 2 || needsDoctor} onClick={() => save()}>
                <Plus size={18} /> {busy ? "Saving…" : taxed ? "Save GST bill" : "Save bill"}
                {!busy && <Hi>बिल सेव</Hi>}
              </button>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}
