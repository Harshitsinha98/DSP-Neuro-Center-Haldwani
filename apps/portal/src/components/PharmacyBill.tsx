/**
 * Pharmacy bill maker. From a visit it starts with the doctors' prescriptions
 * (medicines matched to stock, quantity worked out from dose × days); for a
 * walk-in it starts empty. Batches are picked automatically (first expiry
 * first) by the server, except a line added by scanning a code that names
 * its batch (our DK sticker, or a GS1 code with the batch number): that line
 * is pinned to the scanned batch.
 *
 * Scanning (USB / Bluetooth scanner, camera or a paired phone) adds one strip
 * per scan, or more for a code linked as a box; an unknown code opens ScanLink.
 */
import { Plus, Printer, QrCode, Trash, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";
import { playBeep, useBarcodeScanner } from "../lib/scanner";
import { QrCollect, usePayOptions } from "./QrCollect";
import { fmtExp, ItemSearch, lookupScan, packWord, saleProblem, ScanLink, ScanTools, type PhItem, type ScanBatch } from "./ScanLink";
import { Field, Hi, Sheet, Skeleton, useAsync, useToast } from "./ui";

export { ItemSearch, type PhItem } from "./ScanLink";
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
/** batchId: pinned by a scan; batchLabel shows which batch. */
type Line = { key: string; item: PhItem; qty: number; discountPct: number; from?: string; batchId?: string; batchLabel?: string };

export const rupee = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const est = (l: Line) => ((l.item.mrp ?? 0) / l.item.packSize) * l.qty * (1 - l.discountPct / 100);

export function BillMaker({ appointmentId, initialScan, scanInto, onClose, onDone }: { appointmentId?: string; initialScan?: string; scanInto?: RefObject<((raw: string) => void) | null>; onClose: () => void; onDone: () => void }) {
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
  // Scanning: an unknown code being linked, the line that just got a scan, the last code read.
  const [link, setLink] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [lastScan, setLastScan] = useState<string | null>(null);
  // Scans arrive faster than React re-renders: keep the latest lines here too.
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const putLines = (next: Line[]) => ((linesRef.current = next), setLines(next));

  /** One scan of a known medicine: add its units to the same medicine + batch line, or a new line. */
  function addScanned(item: PhItem, units: number, batch: ScanBatch | null, batches: ScanBatch[]) {
    const problem = saleProblem({ item, batch, batches });
    if (problem) {
      playBeep(false);
      toast(problem, "error");
      return;
    }
    const ls = linesRef.current;
    const i = ls.findIndex((l) => l.item.id === item.id && (l.batchId ?? "") === (batch?.id ?? ""));
    const key = i >= 0 ? ls[i]!.key : `scan-${Date.now()}-${ls.length}`;
    const qty = (i >= 0 ? ls[i]!.qty : 0) + units;
    // Fresh stock figures from the lookup.
    const line: Line = i >= 0 ? { ...ls[i]!, item, qty } : { key, item, qty, discountPct: 0, batchId: batch?.id, batchLabel: batch ? `Batch ${batch.batch} · exp ${fmtExp(batch.expiry)}` : undefined };
    putLines(i >= 0 ? ls.map((l, j) => (j === i ? line : l)) : [...ls, line]);
    setFlash(key);
    setTimeout(() => setFlash((f) => (f === key ? null : f)), 900);
    const inStock = batch ? batch.qty : batches.filter((b) => b.sellable).reduce((s, b) => s + b.qty, 0);
    const onLines = linesRef.current.filter((l) => l.item.id === item.id).reduce((s, l) => s + l.qty, 0);
    if (onLines > item.stock || qty > inStock) {
      playBeep(false);
      toast(`Only ${Math.min(inStock, item.stock)} ${item.unit} of ${item.name} in stock`, "error");
    } else playBeep(true);
  }

  async function onScan(raw: string) {
    if (qrAmount != null) {
      playBeep(false);
      return toast("The QR is on screen. Cancel it to change the bill.", "error");
    }
    setLastScan(raw.replace(/\u001d/g, "␝"));
    try {
      const r = await lookupScan(raw);
      if (r.match === "none" || !r.item) {
        playBeep(false);
        setLink(raw);
        return;
      }
      addScanned(r.item, r.packUnits ?? r.item.packSize, r.batch, r.batches);
    } catch (e) {
      playBeep(false);
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  }
  // Paused while linking a new code, after saving, and until the visit's prescription has loaded (it sets the lines).
  useBarcodeScanner(onScan, { enabled: !link && !done && (!appointmentId || draft != null) });
  // Scans from a phone paired on the page behind this sheet come here while it is open.
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  useEffect(() => {
    if (!scanInto) return;
    scanInto.current = (raw) => (link || done ? (playBeep(false), undefined) : void onScanRef.current(raw));
    return () => void (scanInto.current = null);
  });
  // Counter page: a scan with no bill open starts this bill with that medicine.
  const firstScan = useRef(false);
  useEffect(() => {
    if (initialScan && !firstScan.current) {
      firstScan.current = true;
      void onScan(initialScan);
    }
  }, [initialScan]);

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
    lines: lines.map((l) => ({ itemId: l.item.id, qty: l.qty, discountPct: l.discountPct, ...(l.batchId ? { batchId: l.batchId } : {}) })),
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
            <div className="mb-2">
              <ScanTools onCode={onScan} last={lastScan} />
            </div>
            <ul className="space-y-2">
              {lines.map((l, i) => (
                <li key={l.key} className={`grid grid-cols-[1fr_6rem_5rem_6rem_2.5rem] items-center gap-2 rounded-2xl p-3 ring-1 transition-colors duration-500 ${flash === l.key ? "bg-sage-soft ring-2 ring-sage" : "bg-card ring-rule"}`}>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">
                      {l.item.name} {l.item.strength}
                      {l.item.schedule && <span className="chip ml-1.5 bg-ember-soft text-ember-deep">Sch {l.item.schedule}</span>}
                    </span>
                    <span className="block truncate text-xs text-muted">{l.from ?? l.item.generic}</span>
                    {l.batchLabel && <span className="chip num mt-0.5 bg-sky-soft text-sky">{l.batchLabel} (scanned)</span>}
                    <span className={`block text-xs ${l.qty > l.item.stock ? "font-semibold text-ember-deep" : "text-faint"}`}>
                      Stock {l.item.stock} {l.item.unit}
                      {l.item.packSize > 1 ? ` · ${l.item.packSize}/${packWord(l.item.form)}` : ""}
                      {l.item.packSize > 1 && l.qty >= l.item.packSize ? ` · ${Math.floor(l.qty / l.item.packSize)} ${packWord(l.item.form)}${l.qty % l.item.packSize ? ` + ${l.qty % l.item.packSize}` : ""}` : ""}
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
              <ItemSearch onPick={(item) => putLines([...lines, { key: `${Date.now()}`, item, qty: item.form === "tablet" || item.form === "capsule" ? item.packSize : 1, discountPct: 0 }])} onCode={onScan} placeholder="+ Add medicine (brand or salt, or type a barcode)" />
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
          {link && (
            <ScanLink
              raw={link}
              onClose={() => setLink(null)}
              onLinked={() => {
                const raw = link;
                setLink(null);
                // Look it up again for the stock and batches, then add it like any scan.
                void onScan(raw);
              }}
            />
          )}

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
