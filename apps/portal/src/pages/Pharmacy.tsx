/**
 * Pharmacy (Daksh Medical Store): today's patients from the doctors, counter
 * bills, stock, purchase entry, order list and purchase orders, GST reports.
 */
import { addDays, formatDateLong, istNow } from "@dsp/shared";
import { ArrowRight, ArrowUUpLeft, Barcode, CashRegister, CheckCircle, ClipboardText, DownloadSimple, FileArrowUp, Package, Pill, Plus, Printer, QrCode, Receipt, ShoppingCart, Tag, Trash, Truck, WhatsappLogo } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BillMaker, rupee } from "../components/PharmacyBill";
import { kindTag, QrSvg } from "../components/QrLabel";
import { FORMS, ItemSearch, ItemSheet, lookupScan, packWord, ScanLink, ScanTools, UNIT_FOR, type PhItem, type ScanBatch, type ScanResult } from "../components/ScanLink";
import { Empty, Field, Hi, PageHead, Sheet, Skeleton, Toggle, useAsync, useDialog, useToast } from "../components/ui";
import { del, get, patch, post, put } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useOnLive } from "../lib/live";
import { looksLikeCode, playBeep, useBarcodeScanner } from "../lib/scanner";
import { saveLabelSelection } from "./Labels";

const TABS = [
  ["counter", "Counter"],
  ["stock", "Stock"],
  ["purchase", "Purchase entry"],
  ["orders", "Order list"],
  ["bills", "Bills"],
  ["reports", "Reports"],
  ["settings", "Store & GST"],
] as const;
type Tab = (typeof TABS)[number][0];

const fmtExp = (e: string | null) => (e ? `${e.slice(5, 7)}/${e.slice(2, 4)}` : "—");
const monthsLeft = (e: string) => (Number(e.slice(0, 4)) - Number(istNow().date.slice(0, 4))) * 12 + Number(e.slice(5, 7)) - Number(istNow().date.slice(5, 7));

export default function Pharmacy() {
  const [tab, setTab] = useState<Tab>("counter");
  return (
    <>
      <PageHead title="Pharmacy" sub="Daksh Medical Store · stock, GST bills and orders" />
      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-rule" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`relative shrink-0 px-4 py-3 text-sm font-semibold ${tab === k ? "text-ink" : "text-muted hover:text-ink"}`}>
            {label}
            {tab === k && <motion.span layoutId="ph-tab" className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-ember" />}
          </button>
        ))}
      </div>
      {tab === "counter" && <Counter />}
      {tab === "stock" && <Stock />}
      {tab === "purchase" && <Purchase />}
      {tab === "orders" && <Orders onReceive={() => setTab("purchase")} />}
      {tab === "bills" && <Bills />}
      {tab === "reports" && <Reports />}
      {tab === "settings" && <StoreSettings />}
    </>
  );
}

// ─── Counter: patients sent by the doctors + walk-in bills ────────────────

type MyTask = { id: string; appointment_id: string; kind: string; status: string; patient_name: string; token: string; created_at: string; rx_ids: string | null; instructions: string | null };

function Counter() {
  const tasks = useAsync(() => get<{ tasks: MyTask[] }>("/tasks/mine"), []);
  useOnLive(() => tasks.reload());
  const [visit, setVisit] = useState<string | null>(null);
  const [walkIn, setWalkIn] = useState(false);
  const open = (tasks.data?.tasks ?? []).filter((t) => t.kind === "pharmacy" && ["pending", "in_progress"].includes(t.status));
  const reorder = useAsync(() => get<{ items: unknown[] }>("/pharmacy/reports/reorder"), []);
  const expiry = useAsync(() => get<{ batches: { expired: boolean }[] }>("/pharmacy/reports/expiry"), []);
  const [closeOpen, setCloseOpen] = useState(false);
  // Marg-style quick billing: a scan with no bill open starts a counter bill with that medicine.
  const [firstScan, setFirstScan] = useState<string | undefined>();
  const startWithScan = (raw: string) => (setFirstScan(raw), setWalkIn(true));
  useBarcodeScanner(startWithScan, { enabled: !visit && !walkIn && !closeOpen });
  // A phone paired here keeps working while a bill is open: its scans go into that bill.
  const intoBill = useRef<((raw: string) => void) | null>(null);
  const onCounterCode = (raw: string) => (intoBill.current ? intoBill.current(raw) : startWithScan(raw));
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="display text-2xl">From the doctors</h2>
          <button type="button" className="btn btn-primary" onClick={() => (setFirstScan(undefined), setWalkIn(true))}>
            <Plus size={18} /> Counter bill<Hi>काउंटर बिल</Hi>
          </button>
        </div>
        <div className="mb-4">
          {/* One camera read opens the bill; the bill then has its own camera (opened at once on a phone). */}
          <ScanTools onCode={onCounterCode} hint="scan a medicine to start a counter bill" once />
        </div>
        {!tasks.data ? (
          <Skeleton className="h-40" />
        ) : open.length === 0 ? (
          <Empty title="No patients waiting">Patients appear here with a sound when a doctor sends them to the pharmacy.</Empty>
        ) : (
          <ul className="space-y-3">
            {open.map((t) => (
              <li key={t.id} className="card flex flex-wrap items-center gap-4 p-4">
                <span className="grid size-12 place-items-center rounded-2xl bg-ember text-white">
                  <Pill size={24} weight="fill" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="num block text-xs text-muted">{t.token}</span>
                  <span className="display block text-xl">{t.patient_name}</span>
                  <span className="block text-sm text-muted">{(t.rx_ids ?? "").split(",").filter(Boolean).length || "No"} signed prescription(s){t.instructions ? ` · ${t.instructions}` : ""}</span>
                </span>
                <button type="button" className="btn btn-ember" onClick={() => setVisit(t.appointment_id)}>
                  Make bill<Hi>बिल</Hi> <ArrowRight size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <aside className="space-y-3">
        <div className="card p-4">
          <p className="text-sm text-muted">To order</p>
          <p className="num display text-4xl">{reorder.data?.items.length ?? "…"}</p>
          <p className="text-xs text-faint">medicines low on stock</p>
        </div>
        <div className="card p-4">
          <p className="text-sm text-muted">Expiring soon</p>
          <p className="num display text-4xl">{expiry.data ? expiry.data.batches.filter((b) => !b.expired).length : "…"}</p>
          <p className="text-xs text-faint">{expiry.data?.batches.filter((b) => b.expired).length ?? 0} batch(es) already expired, move them out</p>
        </div>
        <button type="button" className="card flex w-full items-center gap-3 p-4 text-left hover:ring-ember" onClick={() => setCloseOpen(true)}>
          <CashRegister size={28} className="text-ember" />
          <span>
            <span className="block font-semibold">Close the day</span>
            <span className="block text-xs text-faint">Count the cash drawer against today's cash bills</span>
          </span>
        </button>
      </aside>
      {closeOpen && <DayCloseSheet onClose={() => setCloseOpen(false)} />}
      {visit && <BillMaker appointmentId={visit} scanInto={intoBill} onClose={() => setVisit(null)} onDone={() => (setVisit(null), tasks.reload())} />}
      {walkIn && <BillMaker initialScan={firstScan} scanInto={intoBill} onClose={() => setWalkIn(false)} onDone={() => setWalkIn(false)} />}
    </div>
  );
}

type DayTotals = { sales: Record<string, number>; bills: number; refunds: Record<string, number>; cancelled: number; cashSales: number; cashRefunds: number };

/** End of day at the pharmacy counter: expected cash = opening float + cash bills − cash refunds. */
function DayCloseSheet({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [date, setDate] = useState(istNow().date);
  const d = useAsync(() => get<{ closed: { opening_cash: number; expected_cash: number; counted_cash: number; variance: number; note: string | null; closed_name: string | null; closed_at: string } | null; preview: DayTotals }>(`/pharmacy/day-close?date=${date}`), [date]);
  const [opening, setOpening] = useState("");
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const p = d.data?.preview;
  const expected = p ? (Number(opening) || 0) + p.cashSales - p.cashRefunds : 0;
  const variance = counted === "" ? null : Math.round((Number(counted) - expected) * 100) / 100;
  return (
    <Sheet open onClose={onClose} title="Close the pharmacy counter">
      <div className="space-y-4">
        <Field label="Day">
          <input type="date" className="input num" value={date} max={istNow().date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </Field>
        {!d.data || !p ? (
          <Skeleton className="h-40" />
        ) : (
          <>
            <dl className="num grid grid-cols-2 gap-2 text-sm">
              {[
                ["Bills", String(p.bills)],
                ["Cancelled", String(p.cancelled)],
                ["Cash", rupee(p.cashSales)],
                ["UPI", rupee(p.sales.upi ?? 0)],
                ["Card", rupee(p.sales.card ?? 0)],
                ["With visit bill", rupee(p.sales.checkout ?? 0)],
                ["Cash refunds", rupee(p.cashRefunds)],
                ["Other refunds", rupee(Object.entries(p.refunds).filter(([k]) => k !== "cash").reduce((s, [, v]) => s + v, 0))],
              ].map(([k, v]) => (
                <div key={k} className="rounded-xl bg-paper-2 px-3 py-2">
                  <dt className="text-xs text-muted">{k}</dt>
                  <dd className="font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
            {d.data.closed ? (
              <div className="rounded-2xl bg-sage-soft p-4 text-sm">
                <p className="font-semibold text-sage">
                  Closed by {d.data.closed.closed_name ?? "staff"} at {new Date(d.data.closed.closed_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })}
                </p>
                <p className="num mt-1">
                  Opening {rupee(d.data.closed.opening_cash)} · expected {rupee(d.data.closed.expected_cash)} · counted {rupee(d.data.closed.counted_cash)} ·{" "}
                  <b className={d.data.closed.variance === 0 ? "" : "text-ember-deep"}>{d.data.closed.variance >= 0 ? `+${rupee(d.data.closed.variance)}` : `−${rupee(-d.data.closed.variance)}`}</b>
                </p>
                {d.data.closed.note && <p className="mt-1 text-muted">{d.data.closed.note}</p>}
                <p className="mt-2 text-xs text-muted">After closing, only the admin can make or change bills for this day.</p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Opening cash (float) ₹">
                    <input className="input num" inputMode="numeric" value={opening} onChange={(e) => setOpening(e.target.value.replace(/\D/g, ""))} placeholder="0" />
                  </Field>
                  <Field label="Cash counted now ₹">
                    <input className="input num" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value.replace(/[^\d.]/g, ""))} />
                  </Field>
                </div>
                <p className="num text-sm">
                  Expected in the drawer <b>{rupee(expected)}</b>
                  {variance != null && <b className={`ml-2 ${variance === 0 ? "text-sage" : "text-ember-deep"}`}>{variance === 0 ? "· matches" : variance > 0 ? `· ${rupee(variance)} extra` : `· ${rupee(-variance)} short`}</b>}
                </p>
                <Field label="Note" hint={variance ? "Say why the cash doesn't match" : undefined}>
                  <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
                </Field>
                <button
                  type="button"
                  className="btn btn-ember w-full"
                  disabled={busy || counted === "" || (Boolean(variance) && note.trim().length < 3)}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await post("/pharmacy/day-close", { date, openingCash: Number(opening) || 0, countedCash: Number(counted), note: note.trim() || undefined });
                      toast("Day closed");
                      d.reload();
                    } catch (e) {
                      toast(e instanceof Error ? e.message : String(e), "error");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <CashRegister size={18} /> Close the day
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

// ─── Stock ────────────────────────────────────────────────────────────────

function Stock() {
  const toast = useToast();
  const [q, setQ] = useState("");
  const items = useAsync(() => get<{ items: PhItem[] }>(`/pharmacy/items?q=${encodeURIComponent(looksLikeCode(q) ? "" : q)}`), [q]);
  const [edit, setEdit] = useState<PhItem | "new" | null>(null);
  // batchId: the batch a scanned code names, highlighted in the detail.
  const [detail, setDetail] = useState<{ id: string; batchId?: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  // Bulk QR print: all medicines, or only the ones just imported.
  const [bulk, setBulk] = useState<{ only?: string[] } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [countOpen, setCountOpen] = useState(false);
  const [lastScan, setLastScan] = useState<string | null>(null);
  // Stock look-up by scanning: opens the medicine with the scanned batch marked.
  const onScan = async (raw: string) => {
    setLastScan(raw.replace(/\u001d/g, "␝"));
    try {
      const r = await lookupScan(raw);
      if (r.match === "none" || !r.item) {
        playBeep(false);
        setLink(raw);
        return;
      }
      playBeep(true);
      setDetail({ id: r.item.id, batchId: r.batch?.id });
    } catch (e) {
      playBeep(false);
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  useBarcodeScanner(onScan, { enabled: !edit && !detail && !importOpen && !link && !countOpen && !bulk });
  return (
    <div>
      <div className="mb-3">
        <ScanTools onCode={onScan} label="Pharmacy stock" hint="scan a strip to see its stock and batches" last={lastScan} />
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <input
          className="input max-w-sm"
          placeholder="Search by brand or salt, or scan"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && looksLikeCode(q)) (e.preventDefault(), void onScan(q.trim()), setQ(""));
          }}
        />
        <button type="button" className="btn btn-primary" onClick={() => setEdit("new")}>
          <Plus size={16} /> Add medicine
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setCountOpen(true)}>
          <ClipboardText size={16} /> Count stock
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setImportOpen(true)}>
          <FileArrowUp size={16} /> Import from Excel
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setBulk({})}>
          <QrCode size={16} /> Print QR labels
        </button>
      </div>
      {!items.data ? (
        <Skeleton className="h-64" />
      ) : items.data.items.length === 0 ? (
        <Empty title="No medicines yet">Add medicines one by one, or import your current stock list from Excel.</Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="num w-full text-sm">
            <thead className="bg-paper-2 text-left text-xs text-muted">
              <tr>
                {["Medicine", "Salt", "Stock", "Reorder at", "Next expiry", "MRP / pack", "GST", "Rack", ""].map((h) => (
                  <th key={h} className="px-3 py-2 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {items.data.items.map((i) => (
                <tr key={i.id} className={i.active ? "" : "opacity-50"}>
                  <td className="px-3 py-2.5">
                    <button type="button" className="text-left font-semibold hover:text-ember" onClick={() => setDetail({ id: i.id })}>
                      {i.name} <span className="font-normal text-muted">{i.strength}</span>
                    </button>
                    {i.schedule && <span className="chip ml-1.5 bg-ember-soft text-ember-deep">Sch {i.schedule}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-muted">{i.generic}</td>
                  <td className="px-3 py-2.5">
                    <button type="button" onClick={() => setDetail({ id: i.id })} className={`font-semibold whitespace-nowrap hover:underline ${i.stock <= i.reorderLevel ? "text-ember-deep" : ""}`} title="Batches and add stock">
                      {i.stock} {i.unit}
                    </button>
                    {i.stock === 0 && (
                      <button type="button" onClick={() => setDetail({ id: i.id })} className="block text-xs font-semibold text-sky hover:underline">
                        + Add stock
                      </button>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-muted">{i.reorderLevel || "—"}</td>
                  <td className={`px-3 py-2.5 ${i.nextExpiry && monthsLeft(i.nextExpiry) <= 3 ? "font-semibold text-amber" : ""}`}>{fmtExp(i.nextExpiry)}</td>
                  <td className="px-3 py-2.5">{i.mrp != null ? rupee(i.mrp) : "—"}</td>
                  <td className="px-3 py-2.5">{i.gstRate}%</td>
                  <td className="px-3 py-2.5 text-muted">{i.rack}</td>
                  <td className="px-3 py-2.5 text-right">
                    <button type="button" className="text-xs font-semibold text-ink-2 hover:text-ember" onClick={() => setEdit(i)}>
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <ItemSheet item={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), items.reload())} />}
      {detail && <ItemDetail id={detail.id} highlight={detail.batchId} onClose={() => (setDetail(null), items.reload())} />}
      {importOpen && <ImportSheet onClose={() => (setImportOpen(false), items.reload())} onPrint={(ids) => (setImportOpen(false), items.reload(), setBulk({ only: ids }))} />}
      {bulk && <BulkPrintSheet only={bulk.only} onClose={() => setBulk(null)} />}
      {link && <ScanLink raw={link} onClose={() => setLink(null)} onLinked={(item) => (setLink(null), setDetail({ id: item.id }), items.reload())} />}
      {countOpen && <StockCountSheet onClose={() => (setCountOpen(false), items.reload())} />}
    </div>
  );
}

type ItemCode = { code: string; pack_units: number; source: "mfr" | "own"; pack_kind: "strip" | "box" | null; batch_id: string | null; batch: string | null; expiry: string | null; created_at: string; created_name: string | null };

function ItemDetail({ id, highlight, onClose }: { id: string; highlight?: string; onClose: () => void }) {
  const toast = useToast();
  // Stock goes up only through a supplier bill; the admin can add opening stock or a counting surplus.
  const admin = useAuth().user?.role === "admin";
  const codes = useAsync(() => get<{ barcodes: ItemCode[]; own: { strip: string; box: string } | null }>(`/pharmacy/items/${id}/barcodes`), [id]);
  const [newCode, setNewCode] = useState("");
  const [mark, setMark] = useState(highlight);
  const markRef = useRef<HTMLLIElement>(null);
  const linkCode = async (raw: string) => {
    try {
      await post("/pharmacy/barcodes", { code: raw, itemId: id });
      playBeep(true);
      toast("Barcode linked");
      setNewCode("");
      codes.reload();
    } catch (e) {
      playBeep(false);
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  // A scan while this is open: this medicine's code marks its batch; a new code is linked here.
  useBarcodeScanner(async (raw) => {
    try {
      const r = await lookupScan(raw);
      if (r.match === "none") return linkCode(raw);
      if (r.item?.id !== id) {
        playBeep(false);
        return toast(`This barcode belongs to ${r.item?.name ?? "another medicine"}`, "error");
      }
      playBeep(true);
      setMark(r.batch?.id);
      if (!r.batch) toast("Already linked to this medicine");
    } catch (e) {
      playBeep(false);
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  });
  const d = useAsync(() => get<{ item: PhItem; batches: { id: string; batch: string; expiry: string; qty: number; mrp_unit: number; cost_unit: number }[]; moves: { id: number; at: string; qty: number; kind: string; note: string | null; user_name: string | null }[] }>(`/pharmacy/items/${id}`), [id]);
  const [adj, setAdj] = useState<{ batchId: string; qty: string; kind: "adjust" | "expired"; note: string } | null>(null);
  const [add, setAdd] = useState({ batch: "", expiry: "", qty: "", mrpPack: "", costPack: "" });
  // Bring the scanned batch into view once the batches are on screen.
  useEffect(() => markRef.current?.scrollIntoView({ block: "nearest" }), [mark, d.data]);
  return (
    <Sheet open onClose={onClose} title={d.data ? `${d.data.item.name} ${d.data.item.strength}` : "Medicine"} wide>
      {!d.data ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="space-y-5">
          <div>
            <p className="label">Batches in stock</p>
            <ul className="divide-y divide-rule rounded-2xl ring-1 ring-rule">
              {d.data.batches.map((b) => (
                <li key={b.id} ref={b.id === mark ? markRef : undefined} className={`num flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm ${b.id === mark ? "bg-sky-soft" : ""}`}>
                  <span>
                    <b>{b.batch}</b> · exp {fmtExp(b.expiry)} {monthsLeft(b.expiry) < 0 && <span className="chip bg-ember-soft text-ember-deep">expired</span>}
                    {b.id === mark && <span className="chip ml-1.5 bg-sky text-white">scanned</span>}
                  </span>
                  <span>
                    {b.qty} {d.data!.item.unit} · MRP {rupee(b.mrp_unit)}/{d.data!.item.unit} · cost {rupee(b.cost_unit)}
                  </span>
                  <span className="flex items-center gap-3">
                    <a href={`/pharmacy/labels?batches=${encodeURIComponent(b.id)}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-xs font-semibold text-ink-2 hover:text-ember">
                      <Tag size={14} /> Print labels
                    </a>
                    <button type="button" className="text-xs font-semibold text-ink-2 hover:text-ember" onClick={() => setAdj({ batchId: b.id, qty: "", kind: monthsLeft(b.expiry) < 0 ? "expired" : "adjust", note: "" })}>
                      Adjust
                    </button>
                  </span>
                </li>
              ))}
              {d.data.batches.length === 0 && <li className="px-4 py-3 text-sm text-faint">Out of stock</li>}
            </ul>
          </div>
          {codes.data?.own && (
            <div>
              <p className="label">QR labels (no batch)</p>
              <div className="grid grid-cols-2 gap-3">
                {(["strip", "box"] as const).map((kind) => (
                  <div key={kind} className="flex items-center gap-3 rounded-2xl bg-card p-3 ring-1 ring-rule">
                    <QrSvg value={codes.data!.own![kind]} moduleMm={0.9} className="shrink-0" />
                    <div className="min-w-0">
                      <p className="chip bg-ink text-paper">{kindTag({ kind, boxStrips: d.data!.item.boxStrips, form: d.data!.item.form, packSize: d.data!.item.packSize, unit: d.data!.item.unit })}</p>
                      <p className="num mt-1 font-mono text-sm">{codes.data!.own![kind]}</p>
                      <p className="text-xs text-muted">{kind === "strip" ? `1 ${packWord(d.data!.item.form)} per scan` : `${d.data!.item.boxStrips} ${packWord(d.data!.item.form)}s per scan`}</p>
                      <a href={`/pharmacy/labels?items=${encodeURIComponent(id)}&kind=${kind}`} target="_blank" rel="noopener" className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-ink-2 hover:text-ember">
                        <Printer size={14} /> Print
                      </a>
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-xs text-faint">For labels with Exp and batch, use “Print labels” on a batch above.</p>
            </div>
          )}
          <div>
            <p className="label">Barcodes</p>
            <ul className="divide-y divide-rule rounded-2xl ring-1 ring-rule">
              {(codes.data?.barcodes ?? []).map((c) => (
                <li key={c.code} className="num flex flex-wrap items-center justify-between gap-3 px-4 py-2 text-sm">
                  <span className="flex items-center gap-2">
                    <Barcode size={16} className="text-muted" />
                    <span className="font-mono">{c.code}</span>
                    <span className={`chip ${c.source === "own" ? "bg-sky-soft text-sky" : "bg-paper-2 text-muted"}`}>{c.source === "own" ? `our ${c.pack_kind === "box" ? "box" : "strip"} label · ${c.batch ?? "no batch"}` : "company"}</span>
                  </span>
                  <span className="text-xs text-muted">
                    {c.pack_units ? `${c.pack_units} ${d.data!.item.unit} per scan` : c.source === "own" && c.pack_kind === "box" ? `1 box (${d.data!.item.boxStrips} ${packWord(d.data!.item.form)}s) per scan` : `1 ${packWord(d.data!.item.form)} per scan`}
                  </span>
                  {(c.source === "mfr" || admin) && (
                    <button
                      type="button"
                      className="grid size-8 place-items-center rounded-lg text-muted hover:bg-ember-soft hover:text-ember-deep"
                      aria-label={`Remove barcode ${c.code}`}
                      onClick={async () => {
                        try {
                          await del(`/pharmacy/barcodes/${encodeURIComponent(c.code)}`);
                          toast("Barcode removed");
                          codes.reload();
                        } catch (e) {
                          toast(e instanceof Error ? e.message : String(e), "error");
                        }
                      }}
                    >
                      <Trash size={15} />
                    </button>
                  )}
                </li>
              ))}
              {codes.data?.barcodes.length === 0 && <li className="px-4 py-2.5 text-sm text-faint">No barcode yet. Scan the strip now to link it.</li>}
            </ul>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (newCode.trim()) void linkCode(newCode.trim());
              }}
            >
              <input className="input num font-mono" value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="Scan, or type the number under the bars" autoComplete="off" spellCheck={false} />
              <button type="submit" className="btn btn-ghost shrink-0" disabled={!newCode.trim()}>
                <Plus size={16} /> Link
              </button>
            </form>
          </div>
          {!admin && <p className="rounded-2xl bg-paper-2 px-4 py-3 text-sm text-muted">New stock comes in through Purchase entry. Opening stock or stock found on counting is added by the admin.</p>}
          <div className={`rounded-2xl bg-sky-soft/60 p-4 ${admin ? "" : "hidden"}`}>
            <p className="font-semibold">Add stock</p>
            <p className="mb-3 text-xs text-muted">Opening stock or stock found on counting. For a distributor bill use Purchase entry.</p>
            <div className="grid gap-2 sm:grid-cols-5">
              <Field label="Batch">
                <input className="input" value={add.batch} onChange={(e) => setAdd({ ...add, batch: e.target.value.toUpperCase() })} />
              </Field>
              <Field label="Expiry">
                <input type="month" className="input num" value={add.expiry} onChange={(e) => setAdd({ ...add, expiry: e.target.value })} />
              </Field>
              <Field label={`Qty (${d.data.item.unit})`}>
                <input className="input num" inputMode="numeric" value={add.qty} onChange={(e) => setAdd({ ...add, qty: e.target.value.replace(/\D/g, "") })} />
              </Field>
              <Field label="MRP / pack ₹">
                <input className="input num" inputMode="decimal" placeholder={d.data.item.mrp ? String(d.data.item.mrp) : ""} value={add.mrpPack} onChange={(e) => setAdd({ ...add, mrpPack: e.target.value.replace(/[^\d.]/g, "") })} />
              </Field>
              <Field label="Cost / pack ₹">
                <input className="input num" inputMode="decimal" value={add.costPack} onChange={(e) => setAdd({ ...add, costPack: e.target.value.replace(/[^\d.]/g, "") })} />
              </Field>
            </div>
            <button
              type="button"
              className="btn btn-primary mt-3 w-full"
              disabled={!add.batch || !add.expiry || !Number(add.qty) || !(Number(add.mrpPack) || d.data.item.mrp)}
              onClick={async () => {
                try {
                  await post(`/pharmacy/items/${id}/stock`, { batch: add.batch, expiry: add.expiry, qty: Number(add.qty), mrpPack: Number(add.mrpPack) || d.data!.item.mrp, costPack: Number(add.costPack) || 0 });
                  toast(`${add.qty} ${d.data!.item.unit} added`);
                  setAdd({ batch: "", expiry: "", qty: "", mrpPack: "", costPack: "" });
                  d.reload();
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), "error");
                }
              }}
            >
              Add to stock
            </button>
          </div>
          {adj && (
            <div className="grid gap-2 rounded-2xl bg-paper-2 p-4 sm:grid-cols-4">
              <Field label={admin ? "Change (− to remove)" : "Units to remove"}>
                <input className="input num" value={adj.qty} onChange={(e) => setAdj({ ...adj, qty: admin ? e.target.value.replace(/[^\d-]/g, "") : e.target.value.replace(/\D/g, "") ? `-${e.target.value.replace(/\D/g, "")}` : "" })} placeholder="-10" />
              </Field>
              <Field label="Type">
                <select className="input" value={adj.kind} onChange={(e) => setAdj({ ...adj, kind: e.target.value as "adjust" | "expired" })}>
                  <option value="adjust">{admin ? "Count / damage" : "Damaged / short on counting"}</option>
                  <option value="expired">Expired, removed</option>
                </select>
              </Field>
              <Field label="Reason" className="sm:col-span-2">
                <input className="input" value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} placeholder="e.g. strip torn" />
              </Field>
              <button
                type="button"
                className="btn btn-primary sm:col-span-4"
                disabled={!Number(adj.qty) || adj.note.trim().length < 3}
                onClick={async () => {
                  try {
                    await post("/pharmacy/adjust", { batchId: adj.batchId, qty: Number(adj.qty), kind: adj.kind, note: adj.note });
                    toast("Stock updated");
                    setAdj(null);
                    d.reload();
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e), "error");
                  }
                }}
              >
                Save adjustment
              </button>
            </div>
          )}
          <div>
            <p className="label">Stock movements</p>
            <ul className="num max-h-72 divide-y divide-rule overflow-auto text-sm">
              {d.data.moves.map((m) => (
                <li key={m.id} className="flex justify-between gap-3 py-1.5">
                  <span className="text-muted">
                    {new Date(m.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" })} · {m.kind}
                    {m.note ? ` · ${m.note}` : ""}
                    {m.user_name ? ` · ${m.user_name}` : ""}
                  </span>
                  <span className={`font-semibold ${m.qty < 0 ? "text-ember-deep" : "text-sage"}`}>{m.qty > 0 ? `+${m.qty}` : m.qty}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Sheet>
  );
}

// ─── Physical stock count ─────────────────────────────────────────────────

type CountRow = { batchId: string; itemId: string; name: string; strength: string; unit: string; form: string; packSize: number; batch: string; expiry: string; system: number; counted: number; current: number; diff: number; costUnit: number; value: number };
type CountData = {
  count: { id: string; status: string; note: string | null; createdAt: string; createdName: string | null; appliedAt: string | null; appliedName: string | null };
  lines: CountRow[];
  totals: { lines: number; shortUnits: number; shortValue: number; excessUnits: number; excessValue: number; netValue: number };
};
/** What staff have counted so far (the system figure comes back from the server on each save). */
type CountEdit = { batchId: string; itemId: string; name: string; unit: string; packSize: number; form?: string; batch: string; expiry: string; counted: number };

/**
 * Stock-taking by scanning: each scan adds one strip (or what the code is
 * linked as) to that batch's count; a code without a batch asks which batch.
 * Progress is saved as you go, so a count can run over several days.
 */
function StockCountSheet({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const dialog = useDialog();
  const admin = useAuth().user?.role === "admin";
  const [data, setData] = useState<CountData | null>(null);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState("");
  const [edits, setEdits] = useState<CountEdit[]>([]);
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const [dirty, setDirty] = useState(0);
  const [saving, setSaving] = useState(false);
  const [pick, setPick] = useState<{ item: PhItem; batches: ScanBatch[]; units: number } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [lastScan, setLastScan] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const chain = useRef(Promise.resolve());

  const load = (v: CountData) => {
    setData(v);
    setEdits(v.lines.map((l) => ({ batchId: l.batchId, itemId: l.itemId, name: `${l.name} ${l.strength}`.trim(), unit: l.unit, packSize: l.packSize, form: l.form, batch: l.batch, expiry: l.expiry, counted: l.counted })));
  };
  useEffect(() => {
    get<{ counts: { id: string }[] }>("/pharmacy/stock-counts?status=open")
      .then(async (r) => (r.counts[0] ? load(await get<CountData>(`/pharmacy/stock-counts/${r.counts[0].id}`)) : null))
      .catch((e) => toast(e.message, "error"))
      .finally(() => setLoading(false));
  }, []);

  const open = data?.count.status === "open";
  // Saved one after another, each with the full list, so the last edit always wins.
  const save = () => {
    const id = data?.count.id;
    if (!id) return chain.current;
    chain.current = chain.current.then(async () => {
      setSaving(true);
      try {
        const v = await put<CountData>(`/pharmacy/stock-counts/${id}`, { lines: editsRef.current.map((l) => ({ batchId: l.batchId, counted: l.counted })) });
        setData(v);
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), "error");
      } finally {
        setSaving(false);
      }
    });
    return chain.current;
  };
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => void save(), 700);
    return () => clearTimeout(t);
  }, [dirty]);

  const putEdits = (next: CountEdit[]) => ((editsRef.current = next), setEdits(next), setDirty((n) => n + 1));
  /** Add units to a batch's count (a new line goes to the top). */
  function bump(item: PhItem, b: ScanBatch, units: number) {
    const ls = editsRef.current;
    const i = ls.findIndex((l) => l.batchId === b.id);
    if (i >= 0) putEdits(ls.map((l, j) => (j === i ? { ...l, counted: l.counted + units } : l)));
    else putEdits([{ batchId: b.id, itemId: item.id, name: `${item.name} ${item.strength}`.trim(), unit: item.unit, packSize: item.packSize, form: item.form, batch: b.batch, expiry: b.expiry, counted: units }, ...ls]);
    setFlash(b.id);
    setTimeout(() => setFlash((f) => (f === b.id ? null : f)), 900);
    if (units) playBeep(true);
  }
  function choose(r: Pick<ScanResult, "item" | "batch" | "batches">, units: number) {
    const item = r.item!;
    if (r.batch) return bump(item, r.batch, units);
    if (r.batches.length === 1) return bump(item, r.batches[0]!, units);
    if (!r.batches.length) {
      playBeep(false);
      return toast(`${item.name}: no batch in stock in the system. Stock found on counting is added by the admin (Stock → medicine → Add stock).`, "error");
    }
    setPick({ item, batches: r.batches, units });
  }
  async function onScan(raw: string) {
    if (!open) return;
    setLastScan(raw.replace(/\u001d/g, "␝"));
    try {
      const r = await lookupScan(raw);
      if (r.match === "none" || !r.item) {
        playBeep(false);
        return setLink(raw);
      }
      choose(r, r.packUnits ?? r.item.packSize);
    } catch (e) {
      playBeep(false);
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  }
  useBarcodeScanner(onScan, { enabled: open && !pick && !link && !review });

  const sys = new Map((data?.lines ?? []).map((l) => [l.batchId, l]));
  const diffs = (data?.lines ?? []).filter((l) => l.diff !== 0);
  const t = data?.totals;

  return (
    <Sheet open onClose={onClose} title="Count stock" wide>
      {loading ? (
        <Skeleton className="h-60" />
      ) : !data || data.count.status !== "open" ? (
        <div className="space-y-4">
          {data?.count.status === "applied" && (
            <p className="rounded-2xl bg-sage-soft px-4 py-3 text-sm text-sage">
              Count applied. Shortage {rupee(data.totals.shortValue)}, extra {rupee(data.totals.excessValue)} (at cost).
            </p>
          )}
          <p className="text-sm text-muted">Count the shelf batch by batch: scan each strip (or type the number). Only the batches you count are changed; the rest stay as they are.</p>
          <Field label="Note (optional)">
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Rack A–C, June" />
          </Field>
          <button
            type="button"
            className="btn btn-primary w-full"
            onClick={async () => {
              try {
                const r = await post<{ id: string }>("/pharmacy/stock-counts", { note: note.trim() || undefined });
                load(await get<CountData>(`/pharmacy/stock-counts/${r.id}`));
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              }
            }}
          >
            <ClipboardText size={18} /> Start counting
          </button>
        </div>
      ) : review ? (
        <div className="space-y-4">
          <p className="text-sm text-muted">These batches will be corrected to what you counted. Batches not counted are left unchanged.</p>
          <dl className="num grid grid-cols-3 gap-2 text-sm">
            {[
              ["Batches counted", String(t?.lines ?? 0)],
              ["Shortage (at cost)", `${t?.shortUnits ?? 0} units · ${rupee(t?.shortValue ?? 0)}`],
              ["Extra (at cost)", `${t?.excessUnits ?? 0} units · ${rupee(t?.excessValue ?? 0)}`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-paper-2 px-3 py-2">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
          <ul className="num max-h-72 divide-y divide-rule overflow-auto rounded-2xl text-sm ring-1 ring-rule">
            {diffs.map((l) => (
              <li key={l.batchId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                <span>
                  <b>
                    {l.name} {l.strength}
                  </b>{" "}
                  · {l.batch} · exp {fmtExp(l.expiry)}
                  <span className="block text-xs text-muted">
                    System {l.system} · counted {l.counted} {l.unit}
                  </span>
                </span>
                <span className={`font-semibold ${l.diff < 0 ? "text-ember-deep" : "text-sage"}`}>
                  {l.diff < 0 ? `${-l.diff} short` : `${l.diff} extra`} · {rupee(Math.abs(l.value))}
                </span>
              </li>
            ))}
            {diffs.length === 0 && <li className="px-4 py-3 text-faint">Everything counted matches the system.</li>}
          </ul>
          {(t?.excessUnits ?? 0) > 0 && !admin && <p className="rounded-2xl bg-amber-soft px-4 py-3 text-sm text-amber">Some batches have more than the system shows. Only the admin can add stock found on counting: ask the admin to apply this count, or correct those numbers.</p>}
          <Field label="Reason (needed)">
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Monthly stock count" />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setReview(false)}>
              Back to counting
            </button>
            <button
              type="button"
              className="btn btn-ember"
              disabled={busy || reason.trim().length < 3 || ((t?.excessUnits ?? 0) > 0 && !admin)}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = await post<{ adjusted: number }>(`/pharmacy/stock-counts/${data.count.id}/apply`, { reason: reason.trim() });
                  toast(`Stock corrected for ${r.adjusted} batch(es)`);
                  load(await get<CountData>(`/pharmacy/stock-counts/${data.count.id}`));
                  setReview(false);
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), "error");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Applying…" : `Apply ${diffs.length} correction(s)`}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <ScanTools onCode={onScan} label="Stock count" hint="each scan adds one strip to that batch" last={lastScan} />
          <ItemSearch
            onPick={async (item) => {
              try {
                const d = await get<{ batches: { id: string; batch: string; expiry: string; qty: number; mrp_unit: number; gst_rate: number }[] }>(`/pharmacy/items/${item.id}`);
                const cur = istNow().date.slice(0, 7);
                // Picked by name: add the batch with 0 counted and type the number.
                choose({ item, batch: null, batches: d.batches.map((b) => ({ id: b.id, batch: b.batch, expiry: b.expiry, qty: b.qty, mrpUnit: b.mrp_unit, gstRate: b.gst_rate, expired: b.expiry < cur, sellable: b.expiry > cur })) }, 0);
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              }
            }}
            onCode={onScan}
            placeholder="Or find a medicine by name"
          />
          {pick && (
            <div className="rounded-2xl bg-sky-soft/70 p-3">
              <p className="mb-2 text-sm font-semibold">
                Which batch of {pick.item.name}? <span className="font-normal text-muted">(the code doesn't say)</span>
              </p>
              <div className="flex flex-wrap gap-2">
                {pick.batches.map((b) => (
                  <button key={b.id} type="button" className="btn btn-ghost btn-sm num bg-card" onClick={() => (bump(pick.item, b, pick.units), setPick(null))}>
                    {b.batch} · exp {fmtExp(b.expiry)} · {b.qty} {pick.item.unit}
                  </button>
                ))}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPick(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          <div className="flex items-center justify-between text-xs text-muted">
            <span>
              {edits.length} batch(es) counted{data.count.note ? ` · ${data.count.note}` : ""} · started {new Date(data.count.createdAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })}
              {data.count.createdName ? ` by ${data.count.createdName}` : ""}
            </span>
            <span>{saving ? "Saving…" : dirty ? "Saved" : ""}</span>
          </div>
          <ul className="num max-h-[45dvh] divide-y divide-rule overflow-auto rounded-2xl text-sm ring-1 ring-rule">
            {edits.map((l) => {
              const s = sys.get(l.batchId);
              const diff = s && s.counted === l.counted ? s.diff : null;
              return (
                <li key={l.batchId} className={`grid grid-cols-[1fr_5.5rem_5rem_2rem] items-center gap-2 px-3 py-2 transition-colors duration-500 ${flash === l.batchId ? "bg-sage-soft" : ""}`}>
                  <span className="min-w-0">
                    <b className="block truncate">{l.name}</b>
                    <span className="text-xs text-muted">
                      {l.batch} · exp {fmtExp(l.expiry)} · system {s ? s.system : "…"} {l.unit}
                      {l.packSize > 1 ? ` · ${l.packSize}/${packWord(l.form ?? "tablet")}` : ""}
                    </span>
                  </span>
                  <label>
                    <span className="sr-only">Counted {l.name}</span>
                    <input className="input num !min-h-9 text-right" inputMode="numeric" value={l.counted} onChange={(e) => putEdits(edits.map((x) => (x.batchId === l.batchId ? { ...x, counted: Number(e.target.value.replace(/\D/g, "")) || 0 } : x)))} />
                  </label>
                  <span className={`text-right text-xs font-semibold ${diff == null ? "text-faint" : diff < 0 ? "text-ember-deep" : diff > 0 ? "text-sage" : "text-muted"}`}>{diff == null ? "…" : diff === 0 ? "matches" : diff < 0 ? `${-diff} short` : `+${diff} extra`}</span>
                  <button type="button" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-ember-soft hover:text-ember-deep" aria-label={`Remove ${l.name} ${l.batch} from the count`} onClick={() => putEdits(edits.filter((x) => x.batchId !== l.batchId))}>
                    <Trash size={15} />
                  </button>
                </li>
              );
            })}
            {edits.length === 0 && <li className="px-4 py-6 text-center text-faint">Scan the first strip to start.</li>}
          </ul>
          <p className="text-xs text-faint">Batches you don't count are left unchanged. Shortages are written off with a reason; extra stock found is added by the admin only.</p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={async () => {
                if (!(await dialog.confirm({ title: "Cancel this count?", body: "What was counted is thrown away; stock does not change.", confirm: "Cancel count", cancel: "Keep counting", danger: true }))) return;
                try {
                  await post(`/pharmacy/stock-counts/${data.count.id}/cancel`);
                  toast("Count cancelled");
                  onClose();
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), "error");
                }
              }}
            >
              Cancel count
            </button>
            <button type="button" className="btn btn-ember" disabled={!edits.length || busy} onClick={async () => (await save(), setReview(true))}>
              Finish & apply
            </button>
          </div>
        </div>
      )}
      {link && <ScanLink raw={link} onClose={() => setLink(null)} onLinked={() => (setLink(null), void onScan(link))} />}
    </Sheet>
  );
}

/** Column names, matched loosely (Marg / Excel / other billing exports differ). Only the name is needed. */
const COLS: Record<string, string[]> = {
  name: ["name", "item", "item name", "product", "product name", "medicine", "medicine name", "brand", "brand name", "item description", "description", "particulars"],
  generic: ["generic", "salt", "composition", "content", "generic name"],
  strength: ["strength"],
  form: ["form", "type", "dosage form"],
  packSize: ["pack", "pack size", "packing", "units per pack", "conversion", "unit per strip", "units per strip"],
  boxStrips: ["box", "strips per box", "box qty", "box strips", "per box", "strips/box", "packs per box", "box packing"],
  hsn: ["hsn", "hsn code", "hsn/sac"],
  gstRate: ["gst", "gst%", "gst %", "gst rate", "tax", "tax%", "tax %"],
  mrp: ["mrp", "mrp per pack", "mrp/pack"],
  manufacturer: ["company", "manufacturer", "mfr", "mfg", "company name", "mfg by"],
  schedule: ["schedule", "sch"],
  reorderLevel: ["reorder", "reorder level", "min", "min qty"],
  batch: ["batch", "batch no", "batch number"],
  expiry: ["expiry", "exp", "exp date", "expiry date"],
  qty: ["qty", "quantity", "stock", "closing", "closing stock", "stock qty"],
  costPack: ["rate", "purchase rate", "cost", "ptr"],
  barcode: ["barcode", "bar code", "barcode no", "ean", "ean code", "gtin"],
};
const normHead = (h: string) => h.toLowerCase().replace(/[.:*_]/g, " ").replace(/\s+/g, " ").trim();

function parseCsv(text: string) {
  const rows: string[][] = [];
  let cur: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"', i++);
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") (cur.push(cell), (cell = ""));
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      cur.push(cell);
      if (cur.some((c) => c.trim())) rows.push(cur);
      cur = [];
      cell = "";
    } else cell += ch;
  }
  cur.push(cell);
  if (cur.some((c) => c.trim())) rows.push(cur);
  return rows;
}

/** An .xlsx sheet as text cells (the reader is loaded only when a file is chosen). Dates become YYYY-MM. */
async function readXlsx(file: File): Promise<string[][]> {
  const { readSheet } = await import("read-excel-file/universal-single-thread");
  const data = await readSheet(await file.arrayBuffer());
  return data.map((row) =>
    row.map((v) => {
      if (v == null) return "";
      if (v instanceof Date) return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, "0")}`;
      if (typeof v === "number") return Number.isInteger(v) ? v.toFixed(0) : String(v);
      return String(v);
    }),
  );
}

function toExpiry(v: string) {
  const s = v.trim();
  let m = /^(\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (m) return `${m[2]!.length === 2 ? `20${m[2]}` : m[2]}-${m[1]!.padStart(2, "0")}`;
  m = /^(\d{4})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}`;
  m = /^\d{1,2}[/-](\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (m) return `${m[2]!.length === 2 ? `20${m[2]}` : m[2]}-${m[1]!.padStart(2, "0")}`;
  return undefined;
}

/** Rows of a stock list → import rows. The header row is found in the first 15 rows (exports start with title lines). */
function rowsFromTable(table: string[][]) {
  let headAt = -1;
  let idx: Record<string, number> = {};
  for (let r = 0; r < Math.min(15, table.length) && headAt < 0; r++) {
    const head = (table[r] ?? []).map((h) => normHead(String(h)));
    const found = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))]));
    if (found.name! >= 0) (headAt = r), (idx = found);
  }
  if (headAt < 0) return null;
  const num = (v?: string) => (v && v.trim() !== "" && !Number.isNaN(Number(v.replace(/[,₹\s%]/g, ""))) ? Number(v.replace(/[,₹\s%]/g, "")) : undefined);
  return table
    .slice(headAt + 1)
    .map((r) => {
      const g = (k: string) => (idx[k]! >= 0 ? String(r[idx[k]!] ?? "").trim() : undefined);
      const form = (g("form") ?? "").toLowerCase();
      const gst = num(g("gstRate"));
      const nameText = g("name") ?? "";
      // Form from the column, else from the name ("… Tab", "… Syp").
      const hint = form || nameText.toLowerCase();
      const f =
        FORMS.find((x) => form.startsWith(x.slice(0, 3))) ??
        (/\bcap/.test(hint) ? "capsule" : /\b(syr|syp|syrup)\b/.test(hint) ? "syrup" : /\b(susp)\b/.test(hint) ? "suspension" : /\binj/.test(hint) ? "injection" : /\b(drop|drops)\b/.test(hint) ? "drops" : /\b(gel)\b/.test(hint) ? "gel" : /\b(oint)\b/.test(hint) ? "ointment" : /\bcream\b/.test(hint) ? "cream" : "tablet");
      // "10", "10's", "1x10", "1*15" → the last number; "100 ml" bottles are one unit each.
      const packText = g("packSize") ?? "";
      const packNum = /(\d+)\D*$/.exec(packText)?.[1];
      const pack = /\d\s*(ml|gm|g|mg|kg|l)\b/i.test(packText) ? 1 : packNum ? Number(packNum) : f === "tablet" || f === "capsule" ? 10 : 1;
      const boxNum = num(/(\d+)/.exec(g("boxStrips") ?? "")?.[1]);
      return {
        unit: UNIT_FOR[f] ?? "tab",
        name: nameText.slice(0, 120),
        generic: (g("generic") ?? "").slice(0, 160),
        strength: (g("strength") ?? "").slice(0, 40),
        form: f,
        packSize: Math.min(1000, Math.max(1, Math.round(pack))),
        boxStrips: boxNum && boxNum >= 1 ? Math.min(1000, Math.round(boxNum)) : undefined,
        hsn: /^\d{4,8}$/.test((g("hsn") ?? "").replace(/\D/g, "")) ? (g("hsn") ?? "").replace(/\D/g, "") : "3004",
        gstRate: [0, 5, 12, 18, 28].includes(gst ?? -1) ? gst : 12,
        mrp: num(g("mrp")) ?? null,
        manufacturer: (g("manufacturer") ?? "").slice(0, 80),
        schedule: ["H", "H1", "X", "G"].includes((g("schedule") ?? "").toUpperCase()) ? (g("schedule") ?? "").toUpperCase() : "",
        reorderLevel: Math.max(0, Math.round(num(g("reorderLevel")) ?? 0)),
        batch: g("batch") || undefined,
        expiry: g("expiry") ? toExpiry(g("expiry")!) : undefined,
        qty: num(g("qty")) != null ? Math.max(0, Math.round(num(g("qty"))!)) : undefined,
        costPack: num(g("costPack")),
        // Excel shows long numbers as 8.90103E+12 in a CSV: only take a code that is still whole.
        barcode: g("barcode") && !/e\+/i.test(g("barcode")!) ? g("barcode") : undefined,
      };
    })
    .filter((r) => r.name.length >= 2 && !/^(total|grand total)\b/i.test(r.name));
}

const TEMPLATE = [
  ["Name", "Strength", "Form", "Pack", "Strips per box", "MRP", "GST", "HSN", "Company", "Salt", "Batch", "Expiry", "Qty", "Rate", "Barcode"],
  ["Doxinate Plus Tab", "", "tablet", "10", "10", "34.88", "12", "3004", "Maneesh Pharma", "Doxylamine + Pyridoxine + Folic acid", "", "", "", "", ""],
  ["Grilinctus Syrup", "100 ml", "syrup", "1", "6", "118.50", "12", "3004", "Franco-Indian", "Dextromethorphan + Chlorpheniramine", "GS0912", "06/28", "12", "70", ""],
];
function downloadTemplate() {
  const csv = TEMPLATE.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\r\n");
  // BOM so Excel opens it as UTF-8.
  const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "daksh-medicines-template.csv" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

type ImportRow = NonNullable<ReturnType<typeof rowsFromTable>>[number];
type ImportResult = { created: number; updated: number; stocked: number; linked: number; itemIds: string[]; warnings: string[] };

function ImportSheet({ onClose, onPrint }: { onClose: () => void; onPrint: (itemIds: string[]) => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const onFile = async (file: File) => {
    setResult(null);
    setRows(null);
    const ext = file.name.toLowerCase().split(".").pop();
    if (ext === "xls") return toast("This is an old Excel file (.xls). In Excel use File → Save as → Excel Workbook (.xlsx) or CSV, then choose that file.", "error");
    if (ext !== "xlsx" && ext !== "csv" && ext !== "txt") return toast("Choose an Excel (.xlsx) or CSV file", "error");
    setReading(true);
    try {
      const table = ext === "xlsx" ? await readXlsx(file) : parseCsv((await file.text()).replace(/^\ufeff/, ""));
      const out = rowsFromTable(table);
      if (!out) return toast("Could not find a Name / Item / Product column in the first 15 rows", "error");
      if (!out.length) return toast("No medicine names found under the header row", "error");
      setFileName(file.name);
      setRows(out);
    } catch (e) {
      toast(`Could not read this file: ${e instanceof Error ? e.message : String(e)}`, "error");
    } finally {
      setReading(false);
    }
  };
  async function run() {
    if (!rows) return;
    setBusy(true);
    const sum: ImportResult = { created: 0, updated: 0, stocked: 0, linked: 0, itemIds: [], warnings: [] };
    try {
      for (let i = 0; i < rows.length; i += 200) {
        setProgress(`${i} / ${rows.length}`);
        const r = await post<{ created: number; updated: number; stocked: number; linked?: number; warnings?: string[]; itemIds: string[] }>("/pharmacy/import", { rows: rows.slice(i, i + 200) });
        sum.created += r.created;
        sum.stocked += r.stocked;
        sum.linked += r.linked ?? 0;
        sum.warnings.push(...(r.warnings ?? []));
        for (const id of r.itemIds ?? []) if (!sum.itemIds.includes(id)) sum.itemIds.push(id);
      }
      sum.updated = sum.itemIds.length - sum.created;
      setResult(sum);
      setRows(null);
    } catch (e) {
      // Earlier chunks are saved; importing the same file again only fills in what is missing.
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }
  if (result)
    return (
      <Sheet open onClose={onClose} title="Import done">
        <div className="space-y-4 text-sm">
          <div className="rounded-3xl bg-sage-soft p-5 text-center">
            <CheckCircle size={40} weight="fill" className="mx-auto text-sage" />
            <p className="display mt-2 text-3xl">
              <span className="num">{result.itemIds.length}</span> medicines imported
            </p>
            <p className="mt-1 text-base font-semibold text-sage">QR codes ready · क्यूआर कोड तैयार</p>
            <p className="mt-2 text-muted">
              {result.created} new{result.updated ? `, ${result.updated} already in the list` : ""}
              {result.stocked ? ` · ${result.stocked} batches of opening stock` : ""}
              {result.linked ? ` · ${result.linked} company barcodes linked` : ""}
            </p>
          </div>
          <button type="button" className="btn btn-ember h-14 w-full text-base" onClick={() => onPrint(result.itemIds)} disabled={!result.itemIds.length}>
            <QrCode size={22} /> Print QR labels<Hi>लेबल प्रिंट करें</Hi>
          </button>
          <p className="text-center text-xs text-muted">Each medicine has a STRIP label and a BOX label. Next you choose how many of each.</p>
          {result.warnings.length > 0 && (
            <div className="rounded-2xl bg-amber-soft p-3 text-amber">
              <p className="font-semibold">These barcodes were not linked:</p>
              <ul className="mt-1 max-h-40 list-disc overflow-auto pl-5 text-xs">
                {result.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          <button type="button" className="btn btn-ghost w-full" onClick={onClose}>
            Done
          </button>
        </div>
      </Sheet>
    );
  return (
    <Sheet open onClose={onClose} title="Import medicines from Excel" wide>
      <div className="space-y-4 text-sm">
        <ol className="list-decimal space-y-1 pl-5 text-ink-2">
          <li>
            Choose your stock list: an Excel file (<b>.xlsx</b>) or <b>CSV</b>. Only the medicine <b>Name</b> is needed.
          </li>
          <li>Check the first rows, then Import.</li>
          <li>QR codes are made at once: print the STRIP and BOX labels and stick them on.</li>
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          <label className="btn btn-primary cursor-pointer">
            <FileArrowUp size={18} /> {reading ? "Reading…" : "Choose file"}
            <input type="file" className="sr-only" accept=".xlsx,.csv,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => (e.target.files?.[0] && onFile(e.target.files[0]), (e.target.value = ""))} />
          </label>
          <button type="button" className="btn btn-ghost" onClick={downloadTemplate}>
            <DownloadSimple size={16} /> Download template
          </button>
          {fileName && <span className="text-xs text-muted">{fileName}</span>}
        </div>
        <details className="text-xs text-muted">
          <summary className="cursor-pointer font-semibold">Columns it understands</summary>
          <p className="mt-1">
            Name (or Item / Product), and if you have them: Strength, Form, Pack (units per strip), Strips per box (or Box / Box qty), MRP (per strip), GST, HSN, Company, Salt, Schedule, Reorder, Batch, Expiry (MM/YY), Qty (units), Rate (purchase per strip), Barcode. The header row can be anywhere in the first 15 rows. Rows with batch, expiry and qty become opening stock (admin only).
          </p>
        </details>
        {rows && (
          <>
            <p>
              <b className="num">{rows.length}</b> medicines found, {rows.filter((r) => r.batch && r.expiry && r.qty).length} with stock. First rows:
            </p>
            <ul className="max-h-48 overflow-auto rounded-xl bg-paper-2 p-3 text-xs">
              {rows.slice(0, 8).map((r, i) => (
                <li key={i} className="num">
                  <b>{r.name}</b> {r.strength} · {r.form} · pack {r.packSize}
                  {r.boxStrips ? ` · box of ${r.boxStrips}` : ""} · MRP {r.mrp ?? "—"} · GST {r.gstRate}% {r.batch ? `· ${r.batch} ${r.expiry ?? ""} × ${r.qty ?? ""}` : ""}
                </li>
              ))}
            </ul>
            <button type="button" className="btn btn-ember h-12 w-full" disabled={busy} onClick={run}>
              {busy ? `Importing ${progress}…` : `Import ${rows.length} medicines`}
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}

// ─── Bulk QR print ────────────────────────────────────────────────────────

const istDay = (iso?: string) => (iso ? new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(0, 10) : "");
/** Suggested copies: strips in stock (whole strips) and full boxes in that; nothing in stock → 1 + 1. */
const defaultCopies = (i: PhItem) => {
  const strips = i.stock > 0 ? Math.min(200, Math.ceil(i.stock / Math.max(1, i.packSize))) : 1;
  return { strips, boxes: i.stock > 0 ? Math.min(200, Math.floor(strips / Math.max(1, i.boxStrips || 10))) : 1 };
};

/** Stock → "Print QR labels": pick medicines and copies, then open the labels page with exactly those. */
function BulkPrintSheet({ only, onClose }: { only?: string[]; onClose: () => void }) {
  const toast = useToast();
  const list = useAsync(() => get<{ items: PhItem[] }>("/pharmacy/items?q="), []);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "stock" | "today" | "nocode">("all");
  const [mode, setMode] = useState<"batch" | "item">("batch");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(only ?? []));
  const [copies, setCopies] = useState<Record<string, { strips: number; boxes: number }>>({});
  const today = istNow().date;
  const all = useMemo(() => {
    const items = (list.data?.items ?? []).filter((i) => i.active);
    if (!only) return items;
    const order = new Map(only.map((id, n) => [id, n]));
    return items.filter((i) => order.has(i.id)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }, [list.data, only]);
  const shown = all.filter((i) => {
    if (q.trim() && !`${i.name} ${i.strength} ${i.generic}`.toLowerCase().includes(q.trim().toLowerCase())) return false;
    if (filter === "stock") return i.stock > 0;
    if (filter === "today") return istDay(i.createdAt) === today;
    if (filter === "nocode") return !i.hasCompanyCode;
    return true;
  });
  const cp = (i: PhItem) => copies[i.id] ?? defaultCopies(i);
  const setCp = (i: PhItem, k: "strips" | "boxes", v: string) => setCopies((c) => ({ ...c, [i.id]: { ...cp(i), [k]: Math.max(0, Math.min(200, Math.floor(Number(v.replace(/\D/g, "")) || 0))) } }));
  const toggle = (id: string) => setPicked((p) => (p.has(id) ? (p.delete(id), new Set(p)) : new Set(p.add(id))));
  const chosen = all.filter((i) => picked.has(i.id));
  const totals = chosen.reduce((s, i) => ({ strips: s.strips + cp(i).strips, boxes: s.boxes + cp(i).boxes }), { strips: 0, boxes: 0 });
  const open = () => {
    if (chosen.length > 500) return toast("At most 500 medicines at a time", "error");
    const key = saveLabelSelection({ mode, items: chosen.map((i) => ({ itemId: i.id, ...cp(i) })) });
    window.open(`/pharmacy/labels?sel=${key}`, "_blank", "noopener");
  };
  return (
    <Sheet open onClose={onClose} title={only ? "Print QR labels · imported medicines" : "Print QR labels"} wide>
      {!list.data ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <input className="input max-w-xs" placeholder="Search medicine" value={q} onChange={(e) => setQ(e.target.value)} />
            {(
              [
                ["all", "All"],
                ["stock", "In stock"],
                ["today", "Added today"],
                ["nocode", "No company barcode"],
              ] as const
            ).map(([k, t]) => (
              <button key={k} type="button" aria-pressed={filter === k} className={`chip !px-3 !py-1.5 ${filter === k ? "bg-ink text-paper" : "bg-paper-2 text-ink-2"}`} onClick={() => setFilter(k)}>
                {t}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicked((p) => new Set([...p, ...shown.map((i) => i.id)]))}>
              Select all{shown.length !== all.length ? ` (${shown.length})` : ""}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicked((p) => new Set([...p].filter((id) => !shown.some((i) => i.id === id))))}>
              None
            </button>
            <span className="text-muted">{chosen.length} chosen</span>
          </div>
          <ul className="max-h-[46dvh] divide-y divide-rule overflow-auto rounded-2xl ring-1 ring-rule">
            {shown.map((i) => {
              const c = cp(i);
              return (
                <li key={i.id} className={`flex flex-wrap items-center gap-3 px-3 py-2 ${picked.has(i.id) ? "bg-sage-soft/50" : ""}`}>
                  <label className="flex min-w-0 flex-1 items-center gap-3">
                    <input type="checkbox" className="size-5 shrink-0 accent-ember" checked={picked.has(i.id)} onChange={() => toggle(i.id)} />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">
                        {i.name} <span className="font-normal text-muted">{i.strength}</span>
                      </span>
                      <span className="num block text-xs text-muted">
                        {i.stock > 0 ? `${i.stock} ${i.unit} in stock` : "no stock"} · {i.packSize}/{packWord(i.form)} · box of {i.boxStrips}
                        {i.hasCompanyCode ? " · company barcode" : ""}
                      </span>
                    </span>
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    Strip
                    <input className="input num !min-h-9 !w-16 text-right" inputMode="numeric" value={c.strips} onChange={(e) => (setCp(i, "strips", e.target.value), picked.has(i.id) || toggle(i.id))} aria-label={`Strip labels of ${i.name}`} />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    Box
                    <input className="input num !min-h-9 !w-16 text-right" inputMode="numeric" value={c.boxes} onChange={(e) => (setCp(i, "boxes", e.target.value), picked.has(i.id) || toggle(i.id))} aria-label={`Box labels of ${i.name}`} />
                  </label>
                </li>
              );
            })}
            {shown.length === 0 && <li className="px-3 py-4 text-center text-faint">No medicines here</li>}
          </ul>
          <fieldset className="space-y-1.5">
            <legend className="label">Labels</legend>
            <label className="flex items-start gap-2">
              <input type="radio" className="mt-1" checked={mode === "batch"} onChange={() => setMode("batch")} />
              <span>
                <b>One label per batch</b> (with Exp and batch). The copies are shared over the batches in stock, first expiry first; medicines without stock get a label without batch.
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" className="mt-1" checked={mode === "item"} onChange={() => setMode("item")} />
              <span>
                <b>Medicine only</b> (no batch, no Exp). The bill picks the batch that expires first.
              </span>
            </label>
          </fieldset>
          <button type="button" className="btn btn-ember h-12 w-full" disabled={!chosen.length || totals.strips + totals.boxes === 0} onClick={open}>
            <Printer size={18} /> Open {totals.strips} strip + {totals.boxes} box labels
          </button>
        </div>
      )}
    </Sheet>
  );
}

// ─── Purchase entry ───────────────────────────────────────────────────────

type Supplier = { id: string; name: string; gstin: string; phone: string; dl_no: string; address: string; lead_days: number; active: number };
/** auto: fields filled from a scanned code (shown highlighted until staff check / edit them); barcode: what was scanned. */
type PLine = { key: string; item: PhItem; batch: string; expiry: string; packs: string; freePacks: string; ratePack: string; mrpPack: string; discountPct: string; gstRate: number; auto?: string[]; barcode?: string };
const AUTO = "!bg-amber-soft ring-2 ring-amber";

export let pendingOrder: { id: string; supplierId: string; lines: { itemId: string; name: string; packs: number }[] } | null = null;

function Purchase() {
  const dialog = useDialog();
  const toast = useToast();
  const sups = useAsync(() => get<{ suppliers: Supplier[] }>("/pharmacy/suppliers"), []);
  const list = useAsync(() => get<{ purchases: PurchaseRow[] }>(`/pharmacy/purchases?from=${addDays(istNow().date, -60)}&to=${istNow().date}`), []);
  const dns = useAsync(() => get<{ returns: { id: string; number: string; date: string; supplier_name: string; total: number; reason: string | null; lines: { name: string; batch: string; qty: number }[] }[] }>(`/pharmacy/purchase-returns?from=${addDays(istNow().date, -60)}&to=${istNow().date}`), []);
  const order = pendingOrder;
  const [head, setHead] = useState({ supplierId: order?.supplierId ?? "", invoiceNo: "", invoiceDate: istNow().date, orderId: order?.id });
  // Grand total on the supplier's bill, to catch a typing mistake in the lines.
  const [supplierTotal, setSupplierTotal] = useState("");
  const [confirmTotal, setConfirmTotal] = useState(false);
  const [dnFor, setDnFor] = useState<PurchaseRow | null>(null);
  const [lines, setLines] = useState<PLine[]>([]);
  const [supOpen, setSupOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Scanning: an unknown code being linked, the line just scanned, the purchase just saved (for labels).
  const [link, setLink] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [lastScan, setLastScan] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ id: string; total: number; invoiceNo: string } | null>(null);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const putLines = (next: PLine[]) => ((linesRef.current = next), setLines(next));
  const total = lines.reduce((s, l) => {
    const t = Number(l.ratePack) * Number(l.packs) * (1 - Number(l.discountPct || 0) / 100);
    return s + t * (1 + l.gstRate / 100);
  }, 0);
  const newLine = (item: PhItem, packs = ""): PLine => ({ key: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, item, batch: "", expiry: "", packs, freePacks: "", ratePack: "", mrpPack: item.mrp ? String(item.mrp) : "", discountPct: "", gstRate: item.gstRate });
  const addItem = (item: PhItem, packs = "") => putLines([...linesRef.current, newLine(item, packs)]);
  // Editing a field the scan filled counts as checking it.
  const set = (i: number, k: keyof PLine, v: string) => putLines(lines.map((l, j) => (j === i ? { ...l, [k]: v, auto: l.auto?.filter((a) => a !== k) } : l)));

  /** A scan: the medicine's line gets one more pack (or a new line), with batch / expiry from the code when it has them. */
  function applyScan(r: ScanResult, raw: string) {
    const item = r.item!;
    const own = r.source === "own" ? r.batch : null;
    const batchNo = (r.parsed.batch ?? own?.batch ?? "").toUpperCase();
    const expiry = r.parsed.expiry ?? own?.expiry ?? "";
    const packs = Math.max(1, Math.round((r.packUnits ?? item.packSize) / item.packSize));
    const ls = linesRef.current;
    const i = ls.findIndex((l) => l.item.id === item.id && (!batchNo || !l.batch || l.batch.toUpperCase() === batchNo));
    let line: PLine;
    if (i >= 0) {
      const l = ls[i]!;
      const auto = new Set(l.auto);
      line = { ...l, packs: String((Number(l.packs) || 0) + packs), barcode: l.barcode ?? raw };
      if (!l.batch && batchNo) (line.batch = batchNo, auto.add("batch"));
      if (!l.expiry && expiry) (line.expiry = expiry, auto.add("expiry"));
      line.auto = [...auto];
      putLines(ls.map((x, j) => (j === i ? line : x)));
    } else {
      line = { ...newLine(item, String(packs)), batch: batchNo, expiry, barcode: raw, auto: [...(batchNo ? ["batch"] : []), ...(expiry ? ["expiry"] : [])] };
      // Our own sticker knows the batch's MRP.
      if (own) (line.mrpPack = String(Math.round(own.mrpUnit * item.packSize * 100) / 100), line.auto!.push("mrpPack"));
      putLines([...ls, line]);
    }
    playBeep(true);
    setFlash(line.key);
    setTimeout(() => setFlash((f) => (f === line.key ? null : f)), 900);
    // Ready to type the number of packs over the counted one.
    setTimeout(() => document.querySelector<HTMLInputElement>(`[data-packs="${line.key}"]`)?.select(), 0);
  }
  async function onScan(raw: string) {
    setLastScan(raw.replace(/\u001d/g, "␝"));
    try {
      const r = await lookupScan(raw);
      if (r.match === "none" || !r.item) {
        playBeep(false);
        setLink(raw);
        return;
      }
      applyScan(r, raw);
    } catch (e) {
      playBeep(false);
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  }
  useBarcodeScanner(onScan, { enabled: !link && !dnFor && !supOpen });
  // What one pack costs us with GST; above the MRP means a typing mistake (or a loss on every sale).
  const paidPack = (l: PLine) => Number(l.ratePack) * (1 - Number(l.discountPct || 0) / 100) * (1 + l.gstRate / 100);
  const overMrp = (l: PLine) => l.ratePack !== "" && Number(l.mrpPack) > 0 && paidPack(l) > Number(l.mrpPack) + 0.005;
  const expired = (l: PLine) => /^\d{4}-\d{2}$/.test(l.expiry) && l.expiry < istNow().date.slice(0, 7);
  const totalGap = supplierTotal === "" ? 0 : Math.abs(Number(supplierTotal) - Math.round(total * 100) / 100);
  const ok =
    head.supplierId &&
    head.invoiceNo.trim() &&
    lines.length &&
    lines.every((l) => l.batch && /^\d{4}-\d{2}$/.test(l.expiry) && Number(l.packs) > 0 && Number(l.mrpPack) > 0 && l.ratePack !== "" && !overMrp(l) && !expired(l)) &&
    (totalGap <= 1 || confirmTotal);
  return (
    <div className="space-y-6">
      {order && (
        <p className="rounded-2xl bg-sky-soft px-4 py-3 text-sm text-sky">
          Receiving purchase order. Add the medicines below with batch and expiry from the supplier's bill.
        </p>
      )}
      {saved && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-sage-soft px-4 py-3 text-sm">
          <span>
            <b className="text-sage">Stock added</b> · bill {saved.invoiceNo} · {rupee(saved.total)}. Packs without a company barcode need our sticker.
          </span>
          <span className="flex gap-2">
            <a href={`/pharmacy/labels?purchase=${encodeURIComponent(saved.id)}`} target="_blank" rel="noopener" className="btn btn-primary btn-sm">
              <Tag size={16} /> Print labels
            </a>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSaved(null)}>
              Close
            </button>
          </span>
        </div>
      )}
      <div className="card space-y-4 p-5">
        <ScanTools onCode={onScan} label="Purchase entry" hint="scan each strip or box: batch and expiry are read when the code has them" last={lastScan} />
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Supplier" className="sm:col-span-2">
            <div className="flex gap-2">
              <select className="input" value={head.supplierId} onChange={(e) => setHead({ ...head, supplierId: e.target.value })}>
                <option value="">Choose…</option>
                {(sups.data?.suppliers ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-ghost shrink-0" onClick={() => setSupOpen(true)}>
                <Plus size={14} /> New
              </button>
            </div>
          </Field>
          <Field label="Supplier bill no.">
            <input className="input" value={head.invoiceNo} onChange={(e) => setHead({ ...head, invoiceNo: e.target.value })} />
          </Field>
          <Field label="Bill date">
            <input type="date" className="input num" value={head.invoiceDate} onChange={(e) => setHead({ ...head, invoiceDate: e.target.value })} />
          </Field>
          <Field label="Bill total on supplier's bill ₹" hint="Optional; checked against the lines">
            <input className="input num" inputMode="decimal" value={supplierTotal} onChange={(e) => (setSupplierTotal(e.target.value.replace(/[^\d.]/g, "")), setConfirmTotal(false))} />
          </Field>
        </div>
        <div className="overflow-x-auto">
          <table className="num w-full min-w-[56rem] text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                {["Medicine", "Batch", "Expiry", "Packs", "Free", "Rate/pack", "MRP/pack", "Disc %", "GST", ""].map((h) => (
                  <th key={h} className="px-1 py-1 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key} className={`transition-colors duration-500 ${flash === l.key ? "bg-sage-soft" : ""}`}>
                  <td className="px-1 py-1 font-semibold">
                    {l.item.name} <span className="font-normal text-muted">{l.item.strength}</span>
                    {overMrp(l) && <span className="block text-xs font-semibold text-ember-deep">Rate with GST {rupee(Math.round(paidPack(l) * 100) / 100)} is above MRP</span>}
                    {expired(l) && <span className="block text-xs font-semibold text-ember-deep">Already expired</span>}
                    {l.auto?.length ? <span className="block text-xs font-normal text-amber">Read from the barcode: check the yellow fields</span> : null}
                  </td>
                  <td className="px-1 py-1">
                    <input className={`input !min-h-9 w-28 ${l.auto?.includes("batch") ? AUTO : ""}`} value={l.batch} onChange={(e) => set(i, "batch", e.target.value.toUpperCase())} aria-label="Batch" />
                  </td>
                  <td className="px-1 py-1">
                    <input type="month" className={`input !min-h-9 w-36 ${l.auto?.includes("expiry") ? AUTO : ""}`} value={l.expiry} onChange={(e) => set(i, "expiry", e.target.value)} aria-label="Expiry" />
                  </td>
                  {(["packs", "freePacks", "ratePack", "mrpPack", "discountPct"] as const).map((k) => (
                    <td key={k} className="px-1 py-1">
                      <input className={`input !min-h-9 w-20 text-right ${l.auto?.includes(k) ? AUTO : ""}`} inputMode="decimal" value={l[k]} data-packs={k === "packs" ? l.key : undefined} onChange={(e) => set(i, k, e.target.value.replace(/[^\d.]/g, ""))} />
                    </td>
                  ))}
                  <td className="px-1 py-1">
                    <select className="input !min-h-9 w-20" value={l.gstRate} onChange={(e) => putLines(lines.map((x, j) => (j === i ? { ...x, gstRate: Number(e.target.value) } : x)))}>
                      {[0, 5, 12, 18, 28].map((x) => (
                        <option key={x} value={x}>
                          {x}%
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-1 py-1">
                    <button type="button" className="text-xs text-ember-deep" onClick={() => putLines(lines.filter((_, j) => j !== i))}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {order && lines.length === 0 && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={async () => {
              for (const l of order.lines) {
                const r = await get<{ items: PhItem[] }>(`/pharmacy/items/search?q=${encodeURIComponent(l.name.slice(0, 30))}`);
                const it = r.items.find((x) => x.id === l.itemId) ?? r.items[0];
                if (it) addItem(it, String(l.packs));
              }
            }}
          >
            Fill from the purchase order
          </button>
        )}
        <ItemSearch onPick={(i) => addItem(i)} onCode={onScan} placeholder="+ Add medicine from this bill (or scan)" />
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-4">
          <div className="num text-sm text-muted">
            <p>
              Bill total about <b className="text-xl text-ink">{rupee(Math.round(total * 100) / 100)}</b> incl. GST
            </p>
            {totalGap > 1 && (
              <label className="mt-1 flex items-center gap-2 font-semibold text-ember-deep">
                <input type="checkbox" checked={confirmTotal} onChange={(e) => setConfirmTotal(e.target.checked)} />
                Supplier's bill says {rupee(Number(supplierTotal))}, {rupee(totalGap)} different. Save anyway?
              </label>
            )}
          </div>
          <button
            type="button"
            className="btn btn-ember"
            disabled={!ok || busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await post<{ id: string; total: number; linked?: number; barcodeWarnings?: string[] }>("/pharmacy/purchases", {
                  ...head,
                  ...(supplierTotal !== "" ? { supplierTotal: Number(supplierTotal), confirmTotal } : {}),
                  lines: lines.map((l) => ({ itemId: l.item.id, batch: l.batch, expiry: l.expiry, packs: Number(l.packs), freePacks: Number(l.freePacks || 0), ratePack: Number(l.ratePack), mrpPack: Number(l.mrpPack), discountPct: Number(l.discountPct || 0), gstRate: l.gstRate, ...(l.barcode ? { barcode: l.barcode } : {}) })),
                });
                toast(`Stock added · bill ${rupee(r.total)}${r.linked ? ` · ${r.linked} barcode(s) linked` : ""}`);
                for (const w of r.barcodeWarnings ?? []) toast(w, "error");
                setSaved({ id: r.id, total: r.total, invoiceNo: head.invoiceNo });
                pendingOrder = null;
                putLines([]);
                setSupplierTotal("");
                setConfirmTotal(false);
                setHead({ supplierId: head.supplierId, invoiceNo: "", invoiceDate: istNow().date, orderId: undefined });
                list.reload();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            <Truck size={18} /> Save & add to stock
          </button>
        </div>
      </div>
      <section>
        <p className="mb-2 font-semibold">Last 60 days</p>
        <ul className="card divide-y divide-rule text-sm">
          {(list.data?.purchases ?? []).map((p) => (
            <li key={p.id} className={`num flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 ${p.status === "cancelled" ? "text-faint" : ""}`}>
              <span>
                <b className={p.status === "cancelled" ? "line-through" : ""}>{p.supplier_name}</b> · {p.invoice_no} · {formatDateLong(p.invoice_date, "en")}
                {p.status === "cancelled" && <span className="chip ml-1.5 bg-paper-2 text-muted">cancelled</span>}
                {p.supplier_total != null && Math.abs(p.supplier_total - p.total) > 1 && <span className="block text-xs text-amber">Supplier's bill said {rupee(p.supplier_total)}</span>}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                {p.lines} items · <b>{rupee(p.total)}</b>
                {p.status !== "cancelled" && (
                  <>
                    <a href={`/pharmacy/labels?purchase=${encodeURIComponent(p.id)}`} target="_blank" rel="noopener" className="btn btn-ghost btn-sm">
                      <Tag size={14} /> Labels
                    </a>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDnFor(p)}>
                      <ArrowUUpLeft size={14} /> Return to supplier
                    </button>
                    <button
                      type="button"
                      className="text-xs font-semibold text-ember-deep hover:underline"
                      onClick={async () => {
                        const reason = await dialog.prompt({ title: "Cancel this purchase?", body: "Only possible if none of its stock has been sold or moved.", label: "Reason (needed)", required: true, minLength: 3, confirm: "Cancel purchase", cancel: "Keep it", danger: true });
                        if (!reason) return;
                        try {
                          await post(`/pharmacy/purchases/${p.id}/cancel`, { reason });
                          toast("Purchase cancelled, stock taken out");
                          list.reload();
                        } catch (e) {
                          toast(e instanceof Error ? e.message : String(e), "error");
                        }
                      }}
                    >
                      Cancel
                    </button>
                  </>
                )}
              </span>
            </li>
          ))}
          {list.data?.purchases.length === 0 && <li className="px-4 py-3 text-faint">No purchases yet</li>}
        </ul>
      </section>
      <section>
        <p className="mb-2 font-semibold">Returns to suppliers (debit notes)</p>
        <ul className="card divide-y divide-rule text-sm">
          {(dns.data?.returns ?? []).map((r) => (
            <li key={r.id} className="num flex flex-wrap justify-between gap-3 px-4 py-2.5">
              <span>
                <b>{r.number}</b> · {r.supplier_name} · {formatDateLong(r.date, "en")}
                <span className="block text-xs text-muted">
                  {r.lines.map((l) => `${l.name} (${l.batch}) × ${l.qty}`).join(", ")}
                  {r.reason ? ` · ${r.reason}` : ""}
                </span>
              </span>
              <b>{rupee(r.total)}</b>
            </li>
          ))}
          {dns.data?.returns.length === 0 && <li className="px-4 py-3 text-faint">No returns to suppliers in the last 60 days</li>}
        </ul>
      </section>
      {link && <ScanLink raw={link} onClose={() => setLink(null)} onLinked={() => (setLink(null), void onScan(link))} />}
      {dnFor && <SupplierReturnSheet purchase={dnFor} onClose={() => setDnFor(null)} onDone={() => (setDnFor(null), dns.reload())} />}
      {supOpen && <SupplierSheet onClose={() => setSupOpen(false)} onSaved={(id) => (setSupOpen(false), sups.reload(), setHead((h) => ({ ...h, supplierId: id })))} />}
    </div>
  );
}

type PurchaseRow = { id: string; supplier_id: string; invoice_no: string; invoice_date: string; supplier_name: string; total: number; supplier_total: number | null; status: string; lines: number };

/** Debit note: send stock from one supplier bill back (expiry, breakage, wrong item). */
function SupplierReturnSheet({ purchase, onClose, onDone }: { purchase: PurchaseRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const d = useAsync(() => get<{ lines: { batch_id: string; name: string; strength: string; unit: string; batch: string; expiry: string; batch_qty: number; cost_unit: number; gst_rate: number }[] }>(`/pharmacy/purchases/${purchase.id}`), [purchase.id]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  // One row per batch (a bill can have the same batch on two lines).
  const batches = [...new Map((d.data?.lines ?? []).map((l) => [l.batch_id, l])).values()];
  const value = batches.reduce((s, l) => s + (qty[l.batch_id] ?? 0) * l.cost_unit * (1 + l.gst_rate / 100), 0);
  return (
    <Sheet open onClose={onClose} title={`Return to ${purchase.supplier_name}`}>
      {!d.data ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-muted">From bill {purchase.invoice_no}. Valued at the purchase rate with GST.</p>
          {batches.map((l) => (
            <label key={l.batch_id} className="flex items-center justify-between gap-3 text-sm">
              <span>
                <b>
                  {l.name} {l.strength}
                </b>{" "}
                · {l.batch} · exp {fmtExp(l.expiry)}
                <span className="block text-xs text-muted">
                  In stock {l.batch_qty} {l.unit} · cost {rupee(l.cost_unit)}/{l.unit}
                </span>
              </span>
              <input className="input num !w-20 text-right" inputMode="numeric" placeholder="0" value={qty[l.batch_id] || ""} onChange={(e) => setQty({ ...qty, [l.batch_id]: Math.min(l.batch_qty, Number(e.target.value.replace(/\D/g, "")) || 0) })} />
            </label>
          ))}
          <Field label="Reason">
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Near expiry / broken / wrong item" />
          </Field>
          <p className="num text-sm">
            Debit note about <b>{rupee(Math.round(value * 100) / 100)}</b>
          </p>
          <button
            type="button"
            className="btn btn-ember w-full"
            disabled={busy || !Object.values(qty).some(Boolean) || reason.trim().length < 3}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await post<{ number: string; total: number }>("/pharmacy/purchase-returns", {
                  supplierId: purchase.supplier_id,
                  purchaseId: purchase.id,
                  reason,
                  lines: Object.entries(qty)
                    .filter(([, q]) => q > 0)
                    .map(([batchId, q]) => ({ batchId, qty: q })),
                });
                toast(`Debit note ${r.number} · ${rupee(r.total)}`);
                onDone();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            <ArrowUUpLeft size={18} /> Make debit note & take out of stock
          </button>
        </div>
      )}
    </Sheet>
  );
}

function SupplierSheet({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: "", gstin: "", dlNo: "", phone: "", address: "", leadDays: 3 });
  return (
    <Sheet open onClose={onClose} title="New supplier">
      <form
        className="grid gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const r = await post<{ id: string }>("/pharmacy/suppliers", f);
            onSaved(r.id);
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), "error");
          }
        }}
      >
        <Field label="Name">
          <input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Mobile (for WhatsApp orders)">
          <input className="input num" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </Field>
        <Field label="GSTIN">
          <input className="input" value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} />
        </Field>
        <Field label="Drug licence no.">
          <input className="input" value={f.dlNo} onChange={(e) => setF({ ...f, dlNo: e.target.value })} />
        </Field>
        <Field label="Address">
          <input className="input" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
        </Field>
        <button type="submit" className="btn btn-primary">
          Save supplier
        </button>
      </form>
    </Sheet>
  );
}

// ─── Order list & purchase orders ─────────────────────────────────────────

type ReorderItem = { id: string; name: string; strength: string; stock: number; unit: string; pack_size: number; reorder_level: number; sold30: number; daysLeft: number | null; packs: number; supplier_id: string | null; supplier_name: string | null; last_rate: number | null };

function Orders({ onReceive }: { onReceive: () => void }) {
  const toast = useToast();
  const re = useAsync(() => get<{ items: ReorderItem[]; days: number }>("/pharmacy/reports/reorder"), []);
  const sups = useAsync(() => get<{ suppliers: Supplier[] }>("/pharmacy/suppliers"), []);
  const orders = useAsync(() => get<{ orders: { id: string; number: string; supplier_id: string; supplier_name: string; status: string; created_at: string; lines: { itemId: string; name: string; packs: number }[] }[] }>("/pharmacy/orders"), []);
  const [pick, setPick] = useState<Record<string, { packs: number; supplierId: string }>>({});
  const groups = useMemo(() => {
    const m = new Map<string, { itemId: string; name: string; packs: number }[]>();
    for (const [id, p] of Object.entries(pick)) {
      const it = re.data?.items.find((i) => i.id === id);
      if (!it || !p.supplierId) continue;
      m.set(p.supplierId, [...(m.get(p.supplierId) ?? []), { itemId: id, name: `${it.name} ${it.strength}`.trim(), packs: p.packs }]);
    }
    return m;
  }, [pick, re.data]);
  return (
    <div className="space-y-8">
      <section>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="display text-2xl">Order list</h2>
            <p className="text-sm text-muted">At or below reorder level, or won't last {re.data?.days ?? 30} days at the last month's pace.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPick(Object.fromEntries((re.data?.items ?? []).map((i) => [i.id, { packs: i.packs, supplierId: i.supplier_id ?? "" }])))}>
            Select all
          </button>
        </div>
        {!re.data ? (
          <Skeleton className="h-40" />
        ) : re.data.items.length === 0 ? (
          <Empty title="Nothing to order">Stock is above the reorder level for every medicine.</Empty>
        ) : (
          <div className="card overflow-x-auto">
            <table className="num w-full text-sm">
              <thead className="bg-paper-2 text-left text-xs text-muted">
                <tr>
                  {["", "Medicine", "Stock", "Sold 30 days", "Lasts", "Order packs", "Supplier"].map((h) => (
                    <th key={h} className="px-3 py-2 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {re.data.items.map((i) => {
                  const p = pick[i.id];
                  return (
                    <tr key={i.id}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={Boolean(p)}
                          onChange={(e) => {
                            const next = { ...pick };
                            if (e.target.checked) next[i.id] = { packs: i.packs, supplierId: i.supplier_id ?? "" };
                            else delete next[i.id];
                            setPick(next);
                          }}
                          aria-label={`Order ${i.name}`}
                        />
                      </td>
                      <td className="px-3 py-2 font-semibold">
                        {i.name} <span className="font-normal text-muted">{i.strength}</span>
                      </td>
                      <td className={`px-3 py-2 ${i.stock === 0 ? "font-semibold text-ember-deep" : ""}`}>
                        {i.stock} {i.unit}
                      </td>
                      <td className="px-3 py-2">{i.sold30}</td>
                      <td className="px-3 py-2">{i.daysLeft == null ? "—" : `${i.daysLeft} days`}</td>
                      <td className="px-3 py-2">
                        <input className="input !min-h-9 w-20 text-right" inputMode="numeric" value={p?.packs ?? i.packs} onChange={(e) => setPick({ ...pick, [i.id]: { packs: Number(e.target.value.replace(/\D/g, "")) || 1, supplierId: p?.supplierId ?? i.supplier_id ?? "" } })} />
                      </td>
                      <td className="px-3 py-2">
                        <select className="input !min-h-9" value={p?.supplierId ?? i.supplier_id ?? ""} onChange={(e) => setPick({ ...pick, [i.id]: { packs: p?.packs ?? i.packs, supplierId: e.target.value } })}>
                          <option value="">Choose…</option>
                          {(sups.data?.suppliers ?? []).map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {groups.size > 0 && (
          <button
            type="button"
            className="btn btn-ember mt-3"
            onClick={async () => {
              try {
                for (const [supplierId, lines] of groups) await post("/pharmacy/orders", { supplierId, lines });
                toast(`${groups.size} purchase order(s) made`);
                setPick({});
                orders.reload();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              }
            }}
          >
            <ShoppingCart size={18} /> Make {groups.size} purchase order{groups.size > 1 ? "s" : ""}
          </button>
        )}
      </section>
      <section>
        <h2 className="display mb-3 text-2xl">Purchase orders</h2>
        <ul className="card divide-y divide-rule text-sm">
          {(orders.data?.orders ?? []).map((o) => (
            <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <span>
                <b className="num">{o.number}</b> · {o.supplier_name} · {o.lines.length} items <span className={`chip ml-1 ${o.status === "received" ? "bg-sage-soft text-sage" : o.status === "sent" ? "bg-sky-soft text-sky" : "bg-paper-2 text-muted"}`}>{o.status}</span>
                <span className="block text-xs text-muted">{o.lines.map((l) => `${l.name} × ${l.packs}`).join(", ")}</span>
              </span>
              <span className="flex flex-wrap gap-2">
                {o.status !== "received" && o.status !== "cancelled" && (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={async () => {
                        const r = await get<{ waUrl: string }>(`/pharmacy/orders/${o.id}/share`);
                        window.open(r.waUrl, "_blank", "noopener");
                        await patch(`/pharmacy/orders/${o.id}`, { status: "sent" });
                        orders.reload();
                      }}
                    >
                      <WhatsappLogo size={15} /> Send to supplier
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        pendingOrder = { id: o.id, supplierId: o.supplier_id, lines: o.lines };
                        onReceive();
                      }}
                    >
                      <Package size={15} /> Goods received
                    </button>
                  </>
                )}
              </span>
            </li>
          ))}
          {orders.data?.orders.length === 0 && <li className="px-4 py-3 text-faint">No purchase orders yet</li>}
        </ul>
      </section>
    </div>
  );
}

// ─── Bills ────────────────────────────────────────────────────────────────

type SaleRow = { id: string; number: string; date: string; customer_name: string; total: number; pay_mode: string; status: string; returned: number; created_at: string; created_name: string | null };

function Bills() {
  const dialog = useDialog();
  const toast = useToast();
  const [date, setDate] = useState(istNow().date);
  const s = useAsync(() => get<{ sales: SaleRow[] }>(`/pharmacy/sales?from=${date}&to=${date}`), [date]);
  const [ret, setRet] = useState<string | null>(null);
  const live = (s.data?.sales ?? []).filter((x) => x.status === "paid");
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDate(addDays(date, -1))}>
          Previous day
        </button>
        <input type="date" className="input num !min-h-9 !w-auto" value={date} max={istNow().date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <button type="button" className="btn btn-ghost btn-sm" disabled={date >= istNow().date} onClick={() => setDate(addDays(date, 1))}>
          Next day
        </button>
        <p className="num ml-auto text-sm text-muted">
          {live.length} bills · <b className="text-ink">{rupee(live.reduce((a, b) => a + b.total, 0))}</b>
        </p>
      </div>
      <ul className="card divide-y divide-rule text-sm">
        {(s.data?.sales ?? []).map((b) => (
          <li key={b.id} className={`num flex flex-wrap items-center justify-between gap-3 px-4 py-3 ${b.status === "cancelled" ? "text-faint line-through" : ""}`}>
            <span>
              <b>{b.number}</b> · {b.customer_name} · {new Date(b.created_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })}
              <span className="block text-xs text-muted">
                {b.pay_mode === "checkout" ? "with visit bill" : b.pay_mode.toUpperCase()}
                {b.returned ? ` · returned ${rupee(b.returned)}` : ""}
                {b.created_name ? ` · ${b.created_name}` : ""}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <b>{rupee(b.total)}</b>
              <a className="btn btn-ghost btn-sm" href={`/pharmacy/bill/${b.id}?print=1`} target="_blank" rel="noopener">
                <Printer size={14} /> Print
              </a>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => get<{ waUrl: string }>(`/pharmacy/sales/${b.id}/share`).then((r) => window.open(r.waUrl, "_blank", "noopener"))}>
                <WhatsappLogo size={14} />
              </button>
              {b.status === "paid" && (
                <>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRet(b.id)}>
                    Return
                  </button>
                  <button
                    type="button"
                    className="text-xs font-semibold text-ember-deep hover:underline"
                    onClick={async () => {
                      const reason = await dialog.prompt({ title: `Cancel bill ${b.number}?`, body: "The stock goes back on the shelf.", label: "Reason (needed)", required: true, minLength: 3, confirm: "Cancel bill", cancel: "Keep bill", danger: true });
                      if (!reason) return;
                      try {
                        const r = await post<{ refundNeeded: boolean; refundQr: boolean; message: string | null }>(`/pharmacy/sales/${b.id}/cancel`, { reason });
                        toast("Bill cancelled, stock back");
                        // The money has to go back too; a QR payment needs a refund, not cash from the drawer.
                        if (r.message) await dialog.confirm({ title: "Refund needed", body: r.message, confirm: "OK", cancel: "Close" });
                        s.reload();
                      } catch (e) {
                        toast(e instanceof Error ? e.message : String(e), "error");
                      }
                    }}
                  >
                    Cancel
                  </button>
                </>
              )}
            </span>
          </li>
        ))}
        {s.data?.sales.length === 0 && <li className="px-4 py-3 text-faint">No bills on this day</li>}
      </ul>
      {ret && <ReturnSheet saleId={ret} onClose={() => (setRet(null), s.reload())} />}
    </div>
  );
}

const REFUND_MODES = [
  ["cash", "Cash"],
  ["upi", "UPI"],
  ["card", "Card"],
  ["original", "Same way as paid (QR refund)"],
] as const;

function ReturnSheet({ saleId, onClose }: { saleId: string; onClose: () => void }) {
  const toast = useToast();
  const admin = useAuth().user?.role === "admin";
  const d = useAsync(
    () =>
      get<{
        sale: { number: string; pay_mode: string; pay_ref: string | null; date: string };
        lines: { id: string; name: string; batch: string; qty: number; returned_qty: number; amount: number }[];
        returnWindow: { days: number; age: number; open: boolean };
      }>(`/pharmacy/sales/${saleId}`),
    [saleId],
  );
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [refundMode, setRefundMode] = useState<(typeof REFUND_MODES)[number][0] | null>(null);
  const [restock, setRestock] = useState(true);
  const [busy, setBusy] = useState(false);
  const sale = d.data?.sale;
  // Default the refund to how the bill was paid.
  const mode = refundMode ?? (sale ? (/QR/.test(sale.pay_ref ?? "") ? "original" : sale.pay_mode === "upi" ? "upi" : sale.pay_mode === "card" ? "card" : "cash") : "cash");
  const win = d.data?.returnWindow;
  const blocked = Boolean(win && !win.open && !admin);
  return (
    <Sheet open onClose={onClose} title={`Return from ${sale?.number ?? ""}`}>
      {!d.data ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="space-y-3">
          {win && !win.open && (
            <p className={`rounded-2xl px-4 py-3 text-sm ${admin ? "bg-amber-soft text-amber" : "bg-ember-soft text-ember-deep"}`}>
              This bill is {win.age} days old; returns are taken within {win.days} days. {admin ? "You can still take it as admin." : "Ask the admin."}
            </p>
          )}
          {d.data.lines.map((l) => (
            <label key={l.id} className="flex items-center justify-between gap-3 text-sm">
              <span>
                <b>{l.name}</b> · {l.batch}
                <span className="block text-xs text-muted">
                  Sold {l.qty}
                  {l.returned_qty ? `, returned ${l.returned_qty}` : ""}
                </span>
              </span>
              <input className="input num !w-20 text-right" inputMode="numeric" placeholder="0" disabled={l.qty - l.returned_qty <= 0} value={qty[l.id] || ""} onChange={(e) => setQty({ ...qty, [l.id]: Math.min(l.qty - l.returned_qty, Number(e.target.value.replace(/\D/g, "")) || 0) })} />
            </label>
          ))}
          <Field label="Reason">
            <input className="input" placeholder="e.g. patient has some at home" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          {sale?.pay_mode !== "checkout" && (
            <Field label="Money back by">
              <select className="input" value={mode} onChange={(e) => setRefundMode(e.target.value as (typeof REFUND_MODES)[number][0])}>
                {REFUND_MODES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Toggle checked={restock} onChange={setRestock} label="Put back on the shelf" hint={restock ? "Sealed and fine to sell again" : "Opened or damaged: written off, not sold again"} />
          <button
            type="button"
            className="btn btn-ember w-full"
            disabled={busy || blocked || !Object.values(qty).some(Boolean) || reason.trim().length < 3}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await post<{ number: string; total: number; refund: string }>(`/pharmacy/sales/${saleId}/return`, {
                  lines: Object.entries(qty)
                    .filter(([, q]) => q > 0)
                    .map(([lineId, q]) => ({ lineId, qty: q })),
                  reason,
                  refundMode: mode,
                  restock,
                });
                toast(`Credit note ${r.number} · ${rupee(r.total)} ${r.refund === "bill" ? "taken off the visit bill" : r.refund === "original" ? "to refund the way it was paid" : `to refund by ${r.refund.toUpperCase()}`}`);
                onClose();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            {restock ? "Make credit note & put back in stock" : "Make credit note & write off"}
          </button>
        </div>
      )}
    </Sheet>
  );
}

// ─── Reports ──────────────────────────────────────────────────────────────

function Reports() {
  const [which, setWhich] = useState<"sales" | "gst" | "expiry" | "stock" | "h1">("sales");
  const [from, setFrom] = useState(`${istNow().date.slice(0, 8)}01`);
  const [to, setTo] = useState(istNow().date);
  return (
    <div className="print:text-black">
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        {(
          [
            ["sales", "Sales"],
            ["gst", "GST summary"],
            ["expiry", "Expiry"],
            ["stock", "Stock value"],
            ["h1", "Schedule H1 register"],
          ] as const
        ).map(([k, l]) => (
          <button key={k} type="button" onClick={() => setWhich(k)} className={`btn btn-sm ${which === k ? "btn-primary" : "btn-ghost"}`}>
            {l}
          </button>
        ))}
        {["sales", "gst", "h1"].includes(which) && (
          <span className="ml-auto flex items-center gap-2">
            <input type="date" className="input num !min-h-9 !w-auto" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
            <span className="text-muted">to</span>
            <input type="date" className="input num !min-h-9 !w-auto" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} />
          </span>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => print()}>
          <Printer size={14} /> Print
        </button>
      </div>
      {which === "sales" && <SalesReport from={from} to={to} />}
      {which === "gst" && <GstReport from={from} to={to} />}
      {which === "expiry" && <ExpiryReport />}
      {which === "stock" && <StockValue />}
      {which === "h1" && <H1Report from={from} to={to} />}
    </div>
  );
}

const Table = ({ head, rows }: { head: string[]; rows: (string | number)[][] }) => (
  <div className="card overflow-x-auto">
    <table className="num w-full text-sm">
      <thead className="bg-paper-2 text-left text-xs text-muted">
        <tr>
          {head.map((h) => (
            <th key={h} className="px-3 py-2 font-semibold">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-rule">
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j} className="px-3 py-2">
                {c}
              </td>
            ))}
          </tr>
        ))}
        {rows.length === 0 && (
          <tr>
            <td className="px-3 py-3 text-faint" colSpan={head.length}>
              Nothing in this period
            </td>
          </tr>
        )}
      </tbody>
    </table>
  </div>
);

function SalesReport({ from, to }: { from: string; to: string }) {
  const r = useAsync(() => get<{ days: { date: string; bills: number; total: number; taxable: number; gst: number }[]; modes: { pay_mode: string; bills: number; total: number }[]; top: { name: string; qty: number; amount: number }[]; totals: { gross: number; returns: number; net: number } }>(`/pharmacy/reports/sales?from=${from}&to=${to}`), [from, to]);
  if (!r.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-5">
      <dl className="num grid grid-cols-3 gap-3">
        {[
          ["Sales", r.data.totals.gross],
          ["Returns", r.data.totals.returns],
          ["Net", r.data.totals.net],
        ].map(([k, v], i) => (
          <div key={k as string} className={`card px-4 py-3 ${i === 2 ? "bg-ink text-paper" : ""}`}>
            <dt className="text-xs opacity-60">{k}</dt>
            <dd className="display text-3xl">{rupee(v as number)}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-muted">{r.data.modes.map((m) => `${m.pay_mode === "checkout" ? "With visit bill" : m.pay_mode.toUpperCase()} ${rupee(m.total)} (${m.bills})`).join(" · ")}</p>
      <Table head={["Date", "Bills", "Taxable", "GST", "Total"]} rows={r.data.days.map((d) => [d.date, d.bills, rupee(d.taxable), rupee(d.gst), rupee(d.total)])} />
      <p className="font-semibold">Top medicines</p>
      <Table head={["Medicine", "Qty", "Amount"]} rows={r.data.top.map((t) => [t.name, t.qty, rupee(t.amount)])} />
    </div>
  );
}

function GstReport({ from, to }: { from: string; to: string }) {
  const r = useAsync(() => get<{ rows: { hsn: string; gst_rate: number; qty: number; taxable: number; cgst: number; sgst: number; cnTaxable: number; netTaxable: number; netCgst: number; netSgst: number }[]; totals: { taxable: number; cgst: number; sgst: number }; purchases: { taxable: number | null; gst: number | null }; store: { gstin: string; storeName: string }; taxMode: string }>(`/pharmacy/reports/gst?from=${from}&to=${to}`), [from, to]);
  if (!r.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          <b>{r.data.store.storeName}</b> {r.data.store.gstin ? `· GSTIN ${r.data.store.gstin}` : "· GSTIN not set (Store & GST tab)"} · {from} to {to} · Outward supplies (B2C, intra-state)
          {r.data.taxMode !== "regular" && <span className="block text-amber">Billing as {r.data.taxMode}: no GST is charged on new bills.</span>}
        </p>
        <button
          type="button"
          className="btn btn-ghost btn-sm print:hidden"
          onClick={async () => {
            const g = await get<{ csv: string }>(`/pharmacy/reports/gstr1?from=${from}&to=${to}`);
            const url = URL.createObjectURL(new Blob(["\ufeff", g.csv], { type: "text/csv;charset=utf-8" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = `GSTR1-pharmacy-${from}-to-${to}.csv`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          <DownloadSimple size={14} /> GSTR-1 CSV (B2CS, HSN, documents)
        </button>
      </div>
      <Table
        head={["HSN", "GST %", "Qty", "Taxable", "Credit notes", "Net taxable", "CGST", "SGST"]}
        rows={[
          ...r.data.rows.map((x) => [x.hsn, `${x.gst_rate}%`, x.qty, rupee(x.taxable), x.cnTaxable ? `−${rupee(x.cnTaxable)}` : "", rupee(x.netTaxable), rupee(x.netCgst), rupee(x.netSgst)]),
          ["Total", "", "", "", "", rupee(r.data.totals.taxable), rupee(r.data.totals.cgst), rupee(r.data.totals.sgst)],
        ]}
      />
      <p className="text-sm text-muted">
        Purchases in this period: taxable {rupee(r.data.purchases.taxable ?? 0)}, GST paid (input credit) {rupee(r.data.purchases.gst ?? 0)}.
      </p>
    </div>
  );
}

function ExpiryReport() {
  const dialog = useDialog();
  const toast = useToast();
  const r = useAsync(() => get<{ batches: { id: string; name: string; strength: string; batch: string; expiry: string; qty: number; unit: string; cost_value: number; mrp_value: number; supplier_name: string | null; expired: boolean; thisMonth?: boolean }[]; days: number }>("/pharmacy/reports/expiry"), []);
  if (!r.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">Batches expiring in the next {r.data.days} days, and already expired. Return near-expiry stock to the supplier in time.</p>
      <Table
        head={["Medicine", "Batch", "Expiry", "Qty", "Cost value", "Supplier", ""]}
        rows={r.data.batches.map((b) => [
          `${b.name} ${b.strength}`,
          b.batch,
          b.expired ? `${fmtExp(b.expiry)} (expired)` : b.thisMonth ? `${fmtExp(b.expiry)} (this month, not sold)` : fmtExp(b.expiry),
          `${b.qty} ${b.unit}`,
          rupee(b.cost_value),
          b.supplier_name ?? "",
          b.expired ? "Remove →" : "",
        ])}
      />
      {r.data.batches.some((b) => b.expired) && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={async () => {
            if (!(await dialog.confirm({ title: "Remove every expired batch from stock?", body: "Each batch is written off as expired.", confirm: "Remove expired stock", danger: true }))) return;
            for (const b of r.data!.batches.filter((x) => x.expired)) await post("/pharmacy/adjust", { batchId: b.id, qty: -b.qty, kind: "expired", note: "Expired, removed from shelf" });
            toast("Expired stock removed");
            r.reload();
          }}
        >
          Remove all expired from stock
        </button>
      )}
    </div>
  );
}

function StockValue() {
  const r = useAsync(() => get<{ items: { id: string; name: string; strength: string; qty: number; unit: string; expired_qty: number; cost_value: number; mrp_value: number; next_expiry: string | null; rack: string }[]; totals: { cost: number; mrp: number } }>("/pharmacy/reports/stock"), []);
  if (!r.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-3">
      <p className="num text-sm">
        Stock at cost <b>{rupee(r.data.totals.cost)}</b> · at MRP <b>{rupee(r.data.totals.mrp)}</b>
      </p>
      <Table head={["Medicine", "Rack", "Qty", "Expired qty", "Next expiry", "Cost value", "MRP value"]} rows={r.data.items.map((i) => [`${i.name} ${i.strength}`, i.rack, `${i.qty} ${i.unit}`, i.expired_qty || "", fmtExp(i.next_expiry), rupee(i.cost_value), rupee(i.mrp_value)])} />
    </div>
  );
}

function H1Report({ from, to }: { from: string; to: string }) {
  const r = useAsync(() => get<{ rows: { date: string; number: string; customer_name: string; customer_phone: string | null; doctor_name: string | null; name: string; schedule: string; batch: string; qty: number; returned_qty: number }[] }>(`/pharmacy/reports/h1?from=${from}&to=${to}`), [from, to]);
  if (!r.data) return <Skeleton className="h-64" />;
  return <Table head={["Date", "Bill", "Patient", "Doctor", "Medicine", "Sch", "Batch", "Qty"]} rows={r.data.rows.map((x) => [x.date, x.number, `${x.customer_name}${x.customer_phone ? ` (${x.customer_phone})` : ""}`, x.doctor_name ?? "", x.name, x.schedule, x.batch, x.qty - x.returned_qty])} />;
}

// ─── Store details for the GST bill ───────────────────────────────────────

function StoreSettings() {
  const toast = useToast();
  const s = useAsync(() => get<{ store: Record<string, string | number>; taxMode: string }>("/pharmacy/settings"), []);
  const [f, setF] = useState<Record<string, string | number> | null>(null);
  const v = f ?? s.data?.store ?? null;
  if (!v) return <Skeleton className="h-64" />;
  const field = (k: string, label: string, hint?: string, cls = "") => (
    <Field label={label} hint={hint} className={cls}>
      <input className="input" value={String(v[k] ?? "")} onChange={(e) => setF({ ...v, [k]: e.target.value })} />
    </Field>
  );
  return (
    <form
      className="card grid max-w-3xl gap-4 p-5 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          const r = await put<{ taxMode: string }>("/pharmacy/settings", { ...v, gstin: String(v.gstin ?? "").trim().toUpperCase(), lowStockDays: Number(v.lowStockDays) || 30, nearExpiryDays: Number(v.nearExpiryDays) || 90 });
          toast(r.taxMode === "regular" ? "Saved. New bills charge GST." : r.taxMode === "composition" ? "Saved. New bills are Bills of Supply." : "Saved. New bills are cash memos without GST.");
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), "error");
        }
      }}
    >
      {field("storeName", "Store name (on the bill)", undefined, "sm:col-span-2")}
      {field("address", "Address", undefined, "sm:col-span-2")}
      {field("phone", "Phone")}
      <Field
        label="GST registration"
        hint={
          v.regType === "regular"
            ? "Charges CGST + SGST; prints a Tax Invoice"
            : v.regType === "composition"
              ? "Composition scheme: prints a Bill of Supply, no tax collected"
              : "Not registered: prints a cash memo, no GSTIN, no tax"
        }
      >
        <select className="input" value={String(v.regType ?? "unregistered")} onChange={(e) => setF({ ...v, regType: e.target.value })}>
          <option value="regular">Regular (GST charged)</option>
          <option value="composition">Composition scheme</option>
          <option value="unregistered">Not registered</option>
        </select>
      </Field>
      {field("gstin", v.regType === "unregistered" ? "GSTIN (not printed)" : "GSTIN (required)", `15 characters starting with the state code ${v.stateCode || "05"}; the last character is checked`)}
      {field("dlNos", "Drug licence numbers", "Form 20 / 21 numbers", "sm:col-span-2")}
      {field("stateName", "State")}
      {field("stateCode", "State code", "Uttarakhand is 05")}
      {field("pharmacist", "Registered pharmacist")}
      {field("lowStockDays", "Order list covers (days)")}
      {field("nearExpiryDays", "Near-expiry warning (days)")}
      <Field label="Terms printed on the bill" className="sm:col-span-2">
        <textarea className="input min-h-20" value={String(v.terms ?? "")} onChange={(e) => setF({ ...v, terms: e.target.value })} />
      </Field>
      <button type="submit" className="btn btn-primary sm:col-span-2">
        <Receipt size={16} /> Save
      </button>
    </form>
  );
}
