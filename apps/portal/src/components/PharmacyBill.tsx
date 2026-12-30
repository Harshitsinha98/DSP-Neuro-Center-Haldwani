/**
 * Pharmacy bill maker. From a visit it starts with the doctors' prescriptions
 * (medicines matched to stock, quantity worked out from dose × days); for a
 * walk-in it starts empty. Batches are picked automatically (first expiry
 * first) by the server, except a line added by scanning a code that names
 * its batch (our DK sticker, or a GS1 code with the batch number): that line
 * is pinned to the scanned batch.
 *
 * Scanning (USB / Bluetooth scanner, camera or a paired phone) adds one strip
 * per scan, or a whole box for a BOX label or a code linked as a box; an
 * unknown code opens ScanLink.
 *
 * Counter bill: typing a name (2+ letters) or mobile (4+ digits) offers patient
 * records and earlier counter customers (CustomerPicker). Picking a patient
 * fills name, mobile and the doctor of a recent visit, links the bill to the
 * record, and offers the medicines of an unbilled prescription of the last 7
 * days (the same visit draft as a bill from the doctor's list).
 */
import { ClipboardText, Plus, Printer, QrCode, Trash, UserCircle, WhatsappLogo, X } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";
import { playBeep, useBarcodeScanner } from "../lib/scanner";
import { QrCollect, usePayOptions } from "./QrCollect";
import { fmtExp, ItemSearch, lookupScan, packWord, saleProblem, scanAmount, ScanLink, ScanTools, useTouchFirst, type PhItem, type ScanBatch, type ScanResult } from "./ScanLink";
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

/** A patient record or an earlier counter customer, from GET /pharmacy/customers. */
type CustPatient = {
  id: string;
  uid: string;
  name: string;
  phone: string | null;
  age: number | null;
  gender: string | null;
  lastVisit: { date: string; doctorName: string | null } | null;
  prescription: { id: string; number: string; appointmentId: string; doctorName: string; signedAt: string } | null;
};
type CustWalkIn = { name: string; phone: string | null; lastDate: string; bills: number };
type Picked = { kind: "patient"; p: CustPatient } | { kind: "walkin"; c: CustWalkIn };

const shortDate = (d: string) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit", timeZone: "Asia/Kolkata" });
const daysAgo = (d: string) => Math.round((Date.parse(`${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86400_000);
const ageSex = (p: Pick<CustPatient, "age" | "gender">) => [p.age != null ? `${p.age}` : "", p.gender ? p.gender[0]!.toUpperCase() : ""].filter(Boolean).join(" ");

/** The search behind the name and mobile boxes: 2+ letters or 4+ digits, a short pause, newest answer wins. */
function useCustomerSearch(text: string, active: boolean) {
  const [res, setRes] = useState<{ q: string; patients: CustPatient[]; customers: CustWalkIn[] } | null>(null);
  useEffect(() => {
    const q = text.trim();
    const digits = q.replace(/\D/g, "");
    const ok = digits.length >= 4 && digits.length >= q.replace(/[\s+-]/g, "").length - 1 ? true : q.replace(/[^\p{L}]/gu, "").length >= 2;
    if (!active || !ok) return setRes(null);
    let live = true;
    const t = setTimeout(() => {
      get<{ patients: CustPatient[]; customers: CustWalkIn[] }>(`/pharmacy/customers?q=${encodeURIComponent(q)}`)
        .then((r) => live && setRes({ q, ...r }))
        .catch(() => live && setRes(null));
    }, 180);
    return () => ((live = false), clearTimeout(t));
  }, [text, active]);
  return res;
}

/** Name or mobile box with the matching patients / earlier customers under it. */
function CustomerInput({ value, onChange, onPick, phone = false, linked }: { value: string; onChange: (v: string) => void; onPick: (p: Picked) => void; phone?: boolean; linked: boolean }) {
  const [focus, setFocus] = useState(false);
  const [hi, setHi] = useState(0);
  const [typed, setTyped] = useState(false);
  // Only while staff type here (not when a pick filled the box).
  const res = useCustomerSearch(value, focus && typed && !linked);
  const options: Picked[] = res ? [...res.patients.map((p) => ({ kind: "patient" as const, p })), ...res.customers.map((c) => ({ kind: "walkin" as const, c }))] : [];
  const open = focus && options.length > 0;
  const pick = (o?: Picked) => {
    if (!o) return;
    setTyped(false);
    onPick(o);
  };
  return (
    <div className="relative">
      <input
        className={`input ${phone ? "num" : ""}`}
        inputMode={phone ? "tel" : undefined}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        placeholder={phone ? "Mobile, or 4+ digits to search" : "Type 2+ letters to find the patient"}
        value={value}
        onChange={(e) => (setTyped(true), setHi(0), onChange(e.target.value))}
        onFocus={() => setFocus(true)}
        onBlur={() => setTimeout(() => setFocus(false), 150)}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(h + 1, options.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
          else if (e.key === "Enter") (e.preventDefault(), pick(options[hi]));
          else if (e.key === "Escape") setTyped(false);
        }}
      />
      {open && (
        <ul className="absolute inset-x-0 z-40 mt-1 max-h-80 min-w-[18rem] overflow-auto rounded-xl bg-card p-1 shadow-xl ring-1 ring-black/10 sm:min-w-[26rem]" role="listbox">
          {options.map((o, n) => (
            <li key={o.kind === "patient" ? o.p.id : `w${n}`} role="option" aria-selected={n === hi}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)} className={`flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-sm ${n === hi ? "bg-paper-2" : ""}`}>
                {o.kind === "patient" ? (
                  <>
                    <UserCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-sky" />
                    <span className="min-w-0 flex-1">
                      <span className="block">
                        <b>{o.p.name}</b> <span className="num text-xs text-muted">{[o.p.uid, ageSex(o.p), o.p.phone].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="block text-xs text-muted">
                        {o.p.lastVisit ? `Last visit ${shortDate(o.p.lastVisit.date)}${o.p.lastVisit.doctorName ? ` · ${o.p.lastVisit.doctorName}` : ""}` : "No visit yet"}
                        {o.p.prescription && <span className="chip ml-1.5 bg-ember-soft text-ember-deep">Rx not billed</span>}
                      </span>
                    </span>
                  </>
                ) : (
                  <>
                    <UserCircle size={20} className="mt-0.5 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1">
                      <span className="block">
                        <b>{o.c.name}</b> <span className="num text-xs text-muted">{o.c.phone ?? ""}</span>
                      </span>
                      <span className="block text-xs text-muted">
                        Counter customer · {o.c.bills} {o.c.bills === 1 ? "bill" : "bills"}, last {shortDate(o.c.lastDate)}
                      </span>
                    </span>
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function BillMaker({ appointmentId: visitId, initialScan, scanInto, onClose, onDone }: { appointmentId?: string; initialScan?: string; scanInto?: RefObject<((raw: string) => void) | null>; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  // On a phone a bill started by a camera scan opens its camera at once, to scan the next strips.
  const touch = useTouchFirst();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [missing, setMissing] = useState<Draft["lines"]>([]);
  const [customer, setCustomer] = useState({ name: "", phone: "", doctor: "" });
  // Counter bill: the patient record picked in the customer box, and the visit whose prescription was added.
  const [patient, setPatient] = useState<CustPatient | null>(null);
  const [rxVisit, setRxVisit] = useState<string | null>(null);
  const [rxBusy, setRxBusy] = useState(false);
  const appointmentId = visitId ?? rxVisit ?? undefined;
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
  // The visit bill ("Add to visit bill") is offered only on a bill opened from the doctor's list.
  const canCheckout = Boolean(visitId && draft?.checkout?.allowed);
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
  function addScanned(item: PhItem, units: number, batch: ScanBatch | null, batches: ScanBatch[], kind: ScanResult["kind"] = null) {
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
    } else {
      playBeep(true);
      toast(`+ ${scanAmount(item, units, kind)} · ${item.name}`);
    }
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
      addScanned(r.item, r.packUnits ?? r.item.packSize, r.batch, r.batches, r.kind);
    } catch (e) {
      playBeep(false);
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  }
  // Paused while linking a new code, after saving, and until the visit's prescription has loaded (it sets the lines).
  useBarcodeScanner(onScan, { enabled: !link && !done && (!visitId || draft != null) });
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
    if (!visitId) return;
    get<Draft>(`/pharmacy/visits/${visitId}/draft`)
      .then((d) => {
        setDraft(d);
        if (d.checkout?.allowed) setPayMode("checkout");
        setCustomer({ name: d.patient.name, phone: d.patient.phone ? d.patient.phone.replace(/^91/, "") : "", doctor: d.doctorName ?? "" });
        setLines(d.lines.filter((l) => l.item).map((l, i) => ({ key: `${i}`, item: l.item!, qty: l.qty ?? l.item!.packSize, discountPct: 0, from: `${l.medicine.name} · ${[l.medicine.dose, l.medicine.duration].filter(Boolean).join(" × ")}` })));
        setMissing(d.lines.filter((l) => !l.item));
      })
      .catch((e) => toast(e.message, "error"));
  }, [visitId]);

  /** Counter bill: a patient or an earlier customer picked from the list. */
  function pickCustomer(o: Picked) {
    if (o.kind === "walkin") {
      setPatient(null);
      setCustomer((c) => ({ ...c, name: o.c.name, phone: o.c.phone ?? c.phone }));
      return;
    }
    const p = o.p;
    setPatient(p);
    // The doctor of a visit in the last 30 days (needed for Schedule H1, printed on the bill).
    const recent = p.lastVisit?.doctorName && daysAgo(p.lastVisit.date) <= 30 ? p.lastVisit.doctorName : "";
    setCustomer((c) => ({ name: p.name, phone: p.phone ?? c.phone, doctor: recent || c.doctor }));
  }
  function unlinkPatient() {
    setPatient(null);
    if (rxVisit) {
      // The prescription's medicines stay on the bill as ordinary lines, without the visit.
      setRxVisit(null);
      setDraft(null);
      setMissing([]);
    }
  }
  /** "Add medicines from prescription": the visit draft, as on a bill from the doctor's list. */
  async function addFromRx(appt: string) {
    setRxBusy(true);
    try {
      const d = await get<Draft>(`/pharmacy/visits/${appt}/draft`);
      setDraft(d);
      setRxVisit(appt);
      if (d.doctorName) setCustomer((c) => ({ ...c, doctor: d.doctorName ?? c.doctor }));
      const add = d.lines.filter((l) => l.item).map((l, i) => ({ key: `rx-${Date.now()}-${i}`, item: l.item!, qty: l.qty ?? l.item!.packSize, discountPct: 0, from: `${l.medicine.name} · ${[l.medicine.dose, l.medicine.duration].filter(Boolean).join(" × ")}` }));
      putLines([...linesRef.current, ...add]);
      setMissing(d.lines.filter((l) => !l.item));
      toast(`${add.length} medicine${add.length === 1 ? "" : "s"} added from ${d.prescriptions.map((x) => x.number).join(", ")}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setRxBusy(false);
    }
  }

  const total = useMemo(() => Math.round(lines.reduce((s, l) => s + est(l), 0)), [lines]);
  const short = lines.filter((l) => l.qty > l.item.stock);
  const needsDoctor = lines.some((l) => l.item.schedule === "H1") && !customer.doctor.trim() && !draft?.prescriptions.length;

  const saleBody = () => ({
    appointmentId,
    ...(patient && !visitId ? { patientId: patient.id } : {}),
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
    <Sheet open onClose={onClose} title={visitId ? `Medicines · ${draft?.patient.name ?? ""}` : "New counter bill"} wide>
      {visitId && !draft ? (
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
            {visitId ? (
              <>
                <Field label="Patient / customer">
                  <input className="input" value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} />
                </Field>
                <Field label="Mobile (for WhatsApp)">
                  <input className="input num" inputMode="tel" value={customer.phone} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} />
                </Field>
              </>
            ) : (
              <>
                <Field label="Patient / customer">
                  <CustomerInput value={customer.name} linked={Boolean(patient)} onPick={pickCustomer} onChange={(v) => (patient && unlinkPatient(), setCustomer({ ...customer, name: v }))} />
                </Field>
                <Field label="Mobile (for WhatsApp)">
                  <CustomerInput phone value={customer.phone} linked={Boolean(patient)} onPick={pickCustomer} onChange={(v) => (patient && unlinkPatient(), setCustomer({ ...customer, phone: v }))} />
                </Field>
              </>
            )}
            <Field label="Doctor" hint={needsDoctor ? "Needed for Schedule H1 medicines" : undefined}>
              <input className="input" value={customer.doctor} onChange={(e) => setCustomer({ ...customer, doctor: e.target.value })} />
            </Field>
          </div>

          {patient && !visitId && (
            <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-sky-soft px-4 py-2.5 text-sm">
              <UserCircle size={20} weight="fill" className="text-sky" />
              <span className="min-w-0 flex-1">
                Bill linked to <b>{patient.name}</b> <span className="num text-muted">{[patient.uid, ageSex(patient)].filter(Boolean).join(" · ")}</span>
                {patient.lastVisit && (
                  <span className="block text-xs text-muted">
                    Last visit {shortDate(patient.lastVisit.date)}
                    {patient.lastVisit.doctorName ? ` · ${patient.lastVisit.doctorName}` : ""}
                  </span>
                )}
              </span>
              {patient.prescription && !rxVisit && (
                <button type="button" className="btn btn-ember btn-sm" disabled={rxBusy || qrAmount != null} onClick={() => addFromRx(patient.prescription!.appointmentId)}>
                  <ClipboardText size={16} /> {rxBusy ? "Adding…" : `Add medicines from prescription ${patient.prescription.number} (${patient.prescription.doctorName})`}
                </button>
              )}
              {rxVisit && <span className="chip bg-sage-soft text-sage">From {draft?.prescriptions.map((x) => x.number).join(", ")}</span>}
              <button type="button" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-paper-2" onClick={unlinkPatient} disabled={qrAmount != null} aria-label="Unlink the patient record">
                <X size={16} />
              </button>
            </div>
          )}

          <fieldset disabled={qrAmount != null} className="min-w-0">
            <p className="label">Medicines</p>
            <div className="mb-2">
              <ScanTools onCode={onScan} last={lastScan} startCamera={touch ? initialScan : undefined} />
            </div>
            <ul className="space-y-2">
              {lines.map((l, i) => (
                <li key={l.key} className={`grid grid-cols-[5.5rem_6.5rem_1fr_2.5rem] items-center gap-2 rounded-2xl p-3 ring-1 transition-colors duration-500 sm:grid-cols-[1fr_6rem_5rem_6rem_2.5rem] ${flash === l.key ? "bg-sage-soft ring-2 ring-sage" : "bg-card ring-rule"}`}>
                  {/* Phone: the name on its own row, quantity / discount / amount under it. */}
                  <span className="col-span-4 min-w-0 sm:col-span-1">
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
            {visitId && draft && !canCheckout && <p className="mt-1 text-xs font-semibold text-amber">{draft.checkout?.reason ?? "Collect at the pharmacy"}</p>}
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
