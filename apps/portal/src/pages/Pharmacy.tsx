/**
 * Pharmacy (Daksh Medical Store): today's patients from the doctors, counter
 * bills, stock, purchase entry, order list and purchase orders, GST reports.
 */
import { addDays, formatDateLong, istNow } from "@dsp/shared";
import { ArrowRight, FileArrowUp, Package, Pill, Plus, Printer, Receipt, ShoppingCart, Truck, WhatsappLogo } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { BillMaker, ItemSearch, rupee, type PhItem } from "../components/PharmacyBill";
import { Empty, Field, PageHead, Sheet, Skeleton, Toggle, useAsync, useToast } from "../components/ui";
import { get, patch, post, put } from "../lib/api";
import { useOnLive } from "../lib/live";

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

const FORMS = ["tablet", "capsule", "syrup", "suspension", "injection", "cream", "ointment", "gel", "drops", "powder", "inhaler", "other"];
/** Counting unit for each form, so stock reads "40 cap" or "3 bottle". */
const UNIT_FOR: Record<string, string> = { tablet: "tab", capsule: "cap", syrup: "bottle", suspension: "bottle", injection: "vial", cream: "tube", ointment: "tube", gel: "tube", drops: "bottle", powder: "sachet", inhaler: "inhaler", other: "unit" };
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
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="display text-2xl">From the doctors</h2>
          <button type="button" className="btn btn-primary" onClick={() => setWalkIn(true)}>
            <Plus size={18} /> Counter bill
          </button>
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
                  Make bill <ArrowRight size={16} />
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
      </aside>
      {visit && <BillMaker appointmentId={visit} onClose={() => setVisit(null)} onDone={() => (setVisit(null), tasks.reload())} />}
      {walkIn && <BillMaker onClose={() => setWalkIn(false)} onDone={() => setWalkIn(false)} />}
    </div>
  );
}

// ─── Stock ────────────────────────────────────────────────────────────────

function Stock() {
  const [q, setQ] = useState("");
  const items = useAsync(() => get<{ items: PhItem[] }>(`/pharmacy/items?q=${encodeURIComponent(q)}`), [q]);
  const [edit, setEdit] = useState<PhItem | "new" | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input max-w-sm" placeholder="Search by brand or salt" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="btn btn-primary" onClick={() => setEdit("new")}>
          <Plus size={16} /> Add medicine
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setImportOpen(true)}>
          <FileArrowUp size={16} /> Import from Excel (CSV)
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
                    <button type="button" className="text-left font-semibold hover:text-ember" onClick={() => setDetail(i.id)}>
                      {i.name} <span className="font-normal text-muted">{i.strength}</span>
                    </button>
                    {i.schedule && <span className="chip ml-1.5 bg-ember-soft text-ember-deep">Sch {i.schedule}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-muted">{i.generic}</td>
                  <td className="px-3 py-2.5">
                    <button type="button" onClick={() => setDetail(i.id)} className={`font-semibold whitespace-nowrap hover:underline ${i.stock <= i.reorderLevel ? "text-ember-deep" : ""}`} title="Batches and add stock">
                      {i.stock} {i.unit}
                    </button>
                    {i.stock === 0 && (
                      <button type="button" onClick={() => setDetail(i.id)} className="block text-xs font-semibold text-sky hover:underline">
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
      {detail && <ItemDetail id={detail} onClose={() => (setDetail(null), items.reload())} />}
      {importOpen && <ImportSheet onClose={() => (setImportOpen(false), items.reload())} />}
    </div>
  );
}

function ItemSheet({ item, onClose, onSaved }: { item: PhItem | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: item?.name ?? "",
    generic: item?.generic ?? "",
    strength: item?.strength ?? "",
    form: item?.form ?? "tablet",
    packSize: item?.packSize ?? 10,
    unit: item?.unit ?? "tab",
    manufacturer: item?.manufacturer ?? "",
    hsn: item?.hsn ?? "3004",
    gstRate: item?.gstRate ?? 12,
    mrp: item?.mrp ?? null,
    schedule: item?.schedule ?? "",
    reorderLevel: item?.reorderLevel ?? 0,
    rack: item?.rack ?? "",
    active: item?.active ?? true,
  });
  const set = (k: keyof typeof f, v: unknown) => setF({ ...f, [k]: v });
  return (
    <Sheet open onClose={onClose} title={item ? `Edit ${item.name}` : "Add medicine"} wide>
      <form
        className="grid gap-3 sm:grid-cols-6"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            if (item) await put(`/pharmacy/items/${item.id}`, f);
            else await post("/pharmacy/items", f);
            toast("Saved");
            onSaved();
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), "error");
          }
        }}
      >
        <Field label="Brand name" className="sm:col-span-3">
          <input className="input" required value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Pregaba 75" />
        </Field>
        <Field label="Strength" className="sm:col-span-1">
          <input className="input" value={f.strength} onChange={(e) => set("strength", e.target.value)} placeholder="75 mg" />
        </Field>
        <Field label="Form" className="sm:col-span-2">
          <select className="input" value={f.form} onChange={(e) => setF({ ...f, form: e.target.value, unit: UNIT_FOR[e.target.value] ?? f.unit })}>
            {FORMS.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </Field>
        <Field label="Salt (generic)" hint="Doctors find it by this too" className="sm:col-span-4">
          <input className="input" value={f.generic} onChange={(e) => set("generic", e.target.value)} placeholder="Pregabalin 75 mg" />
        </Field>
        <Field label="Company" className="sm:col-span-2">
          <input className="input" value={f.manufacturer} onChange={(e) => set("manufacturer", e.target.value)} />
        </Field>
        <Field label="Units per pack" className="sm:col-span-1">
          <input className="input num" inputMode="numeric" value={f.packSize} onChange={(e) => set("packSize", Number(e.target.value.replace(/\D/g, "")) || 1)} />
        </Field>
        <Field label="Unit" className="sm:col-span-1">
          <input className="input" value={f.unit} onChange={(e) => set("unit", e.target.value)} placeholder="tab / ml / bottle" />
        </Field>
        <Field label="MRP per pack ₹" className="sm:col-span-1">
          <input className="input num" inputMode="decimal" value={f.mrp ?? ""} onChange={(e) => set("mrp", e.target.value === "" ? null : Number(e.target.value))} />
        </Field>
        <Field label="GST %" className="sm:col-span-1">
          <select className="input" value={f.gstRate} onChange={(e) => set("gstRate", Number(e.target.value))}>
            {[0, 5, 12, 18, 28].map((x) => (
              <option key={x} value={x}>
                {x}%
              </option>
            ))}
          </select>
        </Field>
        <Field label="HSN" className="sm:col-span-1">
          <input className="input num" value={f.hsn} onChange={(e) => set("hsn", e.target.value.replace(/\D/g, ""))} />
        </Field>
        <Field label="Schedule" className="sm:col-span-1">
          <select className="input" value={f.schedule} onChange={(e) => set("schedule", e.target.value)}>
            {["", "G", "H", "H1", "X"].map((x) => (
              <option key={x} value={x}>
                {x || "None"}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Order when stock falls to" hint="In units; 0 = use sales pace" className="sm:col-span-2">
          <input className="input num" inputMode="numeric" value={f.reorderLevel} onChange={(e) => set("reorderLevel", Number(e.target.value.replace(/\D/g, "")) || 0)} />
        </Field>
        <Field label="Rack" className="sm:col-span-2">
          <input className="input" value={f.rack} onChange={(e) => set("rack", e.target.value)} />
        </Field>
        <div className="sm:col-span-2 sm:pt-6">
          <Toggle checked={f.active} onChange={(v) => set("active", v)} label="In use" />
        </div>
        <p className="text-xs text-faint sm:col-span-6">Stock is not entered here. After saving, click the stock number to add stock, or use Purchase entry for a distributor bill.</p>
        <button type="submit" className="btn btn-primary sm:col-span-6">
          Save medicine
        </button>
      </form>
    </Sheet>
  );
}

function ItemDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const toast = useToast();
  const d = useAsync(() => get<{ item: PhItem; batches: { id: string; batch: string; expiry: string; qty: number; mrp_unit: number; cost_unit: number }[]; moves: { id: number; at: string; qty: number; kind: string; note: string | null; user_name: string | null }[] }>(`/pharmacy/items/${id}`), [id]);
  const [adj, setAdj] = useState<{ batchId: string; qty: string; kind: "adjust" | "expired"; note: string } | null>(null);
  const [add, setAdd] = useState({ batch: "", expiry: "", qty: "", mrpPack: "", costPack: "" });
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
                <li key={b.id} className="num flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
                  <span>
                    <b>{b.batch}</b> · exp {fmtExp(b.expiry)} {monthsLeft(b.expiry) < 0 && <span className="chip bg-ember-soft text-ember-deep">expired</span>}
                  </span>
                  <span>
                    {b.qty} {d.data!.item.unit} · MRP {rupee(b.mrp_unit)}/{d.data!.item.unit} · cost {rupee(b.cost_unit)}
                  </span>
                  <button type="button" className="text-xs font-semibold text-ink-2 hover:text-ember" onClick={() => setAdj({ batchId: b.id, qty: "", kind: monthsLeft(b.expiry) < 0 ? "expired" : "adjust", note: "" })}>
                    Adjust
                  </button>
                </li>
              ))}
              {d.data.batches.length === 0 && <li className="px-4 py-3 text-sm text-faint">Out of stock</li>}
            </ul>
          </div>
          <div className="rounded-2xl bg-sky-soft/60 p-4">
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
              <Field label="Change (− to remove)">
                <input className="input num" value={adj.qty} onChange={(e) => setAdj({ ...adj, qty: e.target.value.replace(/[^\d-]/g, "") })} placeholder="-10" />
              </Field>
              <Field label="Type">
                <select className="input" value={adj.kind} onChange={(e) => setAdj({ ...adj, kind: e.target.value as "adjust" | "expired" })}>
                  <option value="adjust">Count / damage</option>
                  <option value="expired">Expired, removed</option>
                </select>
              </Field>
              <Field label="Reason" className="sm:col-span-2">
                <input className="input" value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} placeholder="e.g. strip torn" />
              </Field>
              <button
                type="button"
                className="btn btn-primary sm:col-span-4"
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

/** CSV with a header row. Column names are matched loosely (Marg/Excel exports differ). */
const COLS: Record<string, string[]> = {
  name: ["name", "item", "item name", "product", "medicine", "brand"],
  generic: ["generic", "salt", "composition", "content"],
  strength: ["strength"],
  form: ["form", "type"],
  packSize: ["pack", "pack size", "packing", "units per pack", "conversion"],
  hsn: ["hsn", "hsn code"],
  gstRate: ["gst", "gst%", "gst rate", "tax", "tax%"],
  mrp: ["mrp", "mrp per pack"],
  manufacturer: ["company", "manufacturer", "mfr", "mfg"],
  schedule: ["schedule", "sch"],
  reorderLevel: ["reorder", "reorder level", "min", "min qty"],
  batch: ["batch", "batch no", "batch no."],
  expiry: ["expiry", "exp", "exp date", "expiry date"],
  qty: ["qty", "quantity", "stock", "closing", "closing stock"],
  costPack: ["rate", "purchase rate", "cost", "ptr"],
};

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

function ImportSheet({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const onFile = async (file: File) => {
    const table = parseCsv(await file.text());
    const head = (table[0] ?? []).map((h) => h.trim().toLowerCase());
    const idx = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))]));
    if (idx.name! < 0) return toast("Could not find a Name / Item column in the first row", "error");
    const num = (v?: string) => (v && v.trim() !== "" && !Number.isNaN(Number(v.replace(/[,₹\s%]/g, ""))) ? Number(v.replace(/[,₹\s%]/g, "")) : undefined);
    const out = table.slice(1).map((r) => {
      const g = (k: string) => (idx[k]! >= 0 ? r[idx[k]!]?.trim() : undefined);
      const form = (g("form") ?? "").toLowerCase();
      const gst = num(g("gstRate"));
      const f = FORMS.find((x) => form.startsWith(x.slice(0, 3))) ?? (/(cap)/.test(form) ? "capsule" : /syr|syp/.test(form) ? "syrup" : "tablet");
      return {
        unit: UNIT_FOR[f] ?? "tab",
        name: g("name") ?? "",
        generic: g("generic") ?? "",
        strength: g("strength") ?? "",
        form: f,
        packSize: Math.max(1, Math.round(num(g("packSize")?.replace(/\D+$/, "")) ?? 10)),
        hsn: (g("hsn") ?? "3004").replace(/\D/g, "") || "3004",
        gstRate: [0, 5, 12, 18, 28].includes(gst ?? -1) ? gst : 12,
        mrp: num(g("mrp")) ?? null,
        manufacturer: g("manufacturer") ?? "",
        schedule: ["H", "H1", "X", "G"].includes((g("schedule") ?? "").toUpperCase()) ? (g("schedule") ?? "").toUpperCase() : "",
        reorderLevel: Math.round(num(g("reorderLevel")) ?? 0),
        batch: g("batch") || undefined,
        expiry: g("expiry") ? toExpiry(g("expiry")!) : undefined,
        qty: num(g("qty")) != null ? Math.round(num(g("qty"))!) : undefined,
        costPack: num(g("costPack")),
      };
    }).filter((r) => r.name.length >= 2);
    setRows(out);
  };
  return (
    <Sheet open onClose={onClose} title="Import medicines from Excel" wide>
      <div className="space-y-4 text-sm">
        <p className="text-muted">
          In Excel (or your billing software) export the stock list as <b>CSV</b>. First row must have column names. Recognised columns: Name, Salt/Generic, Strength, Form, Pack, HSN, GST, MRP (per pack), Company, Schedule, Reorder, Batch, Expiry (MM/YY), Qty (units), Rate (purchase per pack). Rows with batch, expiry and qty become opening stock.
        </p>
        <input type="file" accept=".csv,text/csv" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        {rows && (
          <>
            <p>
              <b>{rows.length}</b> medicines found, {rows.filter((r) => r.batch && r.expiry && r.qty).length} with stock. First rows:
            </p>
            <ul className="max-h-48 overflow-auto rounded-xl bg-paper-2 p-3 text-xs">
              {rows.slice(0, 8).map((r, i) => (
                <li key={i} className="num">
                  {String(r.name)} {String(r.strength)} · pack {String(r.packSize)} · MRP {String(r.mrp ?? "—")} · GST {String(r.gstRate)}% {r.batch ? `· ${String(r.batch)} ${String(r.expiry)} × ${String(r.qty)}` : ""}
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="btn btn-primary w-full"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                let created = 0;
                let stocked = 0;
                try {
                  for (let i = 0; i < rows.length; i += 200) {
                    setProgress(`${i} / ${rows.length}`);
                    const r = await post<{ created: number; stocked: number }>("/pharmacy/import", { rows: rows.slice(i, i + 200) });
                    created += r.created;
                    stocked += r.stocked;
                  }
                  toast(`${created} medicines added, ${stocked} batches of opening stock`);
                  onClose();
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), "error");
                } finally {
                  setBusy(false);
                  setProgress("");
                }
              }}
            >
              {busy ? `Importing ${progress}…` : `Import ${rows.length} medicines`}
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}

// ─── Purchase entry ───────────────────────────────────────────────────────

type Supplier = { id: string; name: string; gstin: string; phone: string; dl_no: string; address: string; lead_days: number; active: number };
type PLine = { item: PhItem; batch: string; expiry: string; packs: string; freePacks: string; ratePack: string; mrpPack: string; discountPct: string; gstRate: number };

export let pendingOrder: { id: string; supplierId: string; lines: { itemId: string; name: string; packs: number }[] } | null = null;

function Purchase() {
  const toast = useToast();
  const sups = useAsync(() => get<{ suppliers: Supplier[] }>("/pharmacy/suppliers"), []);
  const list = useAsync(() => get<{ purchases: { id: string; invoice_no: string; invoice_date: string; supplier_name: string; total: number; lines: number }[] }>(`/pharmacy/purchases?from=${addDays(istNow().date, -60)}&to=${istNow().date}`), []);
  const order = pendingOrder;
  const [head, setHead] = useState({ supplierId: order?.supplierId ?? "", invoiceNo: "", invoiceDate: istNow().date, orderId: order?.id });
  const [lines, setLines] = useState<PLine[]>([]);
  const [supOpen, setSupOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const total = lines.reduce((s, l) => {
    const t = Number(l.ratePack) * Number(l.packs) * (1 - Number(l.discountPct || 0) / 100);
    return s + t * (1 + l.gstRate / 100);
  }, 0);
  const addItem = (item: PhItem, packs = "") => setLines((ls) => [...ls, { item, batch: "", expiry: "", packs, freePacks: "", ratePack: "", mrpPack: item.mrp ? String(item.mrp) : "", discountPct: "", gstRate: item.gstRate }]);
  const set = (i: number, k: keyof PLine, v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const ok = head.supplierId && head.invoiceNo.trim() && lines.length && lines.every((l) => l.batch && /^\d{4}-\d{2}$/.test(l.expiry) && Number(l.packs) > 0 && Number(l.mrpPack) > 0 && l.ratePack !== "");
  return (
    <div className="space-y-6">
      {order && (
        <p className="rounded-2xl bg-sky-soft px-4 py-3 text-sm text-sky">
          Receiving purchase order. Add the medicines below with batch and expiry from the supplier's bill.
        </p>
      )}
      <div className="card space-y-4 p-5">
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
                <tr key={i}>
                  <td className="px-1 py-1 font-semibold">
                    {l.item.name} <span className="font-normal text-muted">{l.item.strength}</span>
                  </td>
                  <td className="px-1 py-1">
                    <input className="input !min-h-9 w-28" value={l.batch} onChange={(e) => set(i, "batch", e.target.value.toUpperCase())} />
                  </td>
                  <td className="px-1 py-1">
                    <input type="month" className="input !min-h-9 w-36" value={l.expiry} onChange={(e) => set(i, "expiry", e.target.value)} />
                  </td>
                  {(["packs", "freePacks", "ratePack", "mrpPack", "discountPct"] as const).map((k) => (
                    <td key={k} className="px-1 py-1">
                      <input className="input !min-h-9 w-20 text-right" inputMode="decimal" value={l[k]} onChange={(e) => set(i, k, e.target.value.replace(/[^\d.]/g, ""))} />
                    </td>
                  ))}
                  <td className="px-1 py-1">
                    <select className="input !min-h-9 w-20" value={l.gstRate} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, gstRate: Number(e.target.value) } : x)))}>
                      {[0, 5, 12, 18, 28].map((x) => (
                        <option key={x} value={x}>
                          {x}%
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-1 py-1">
                    <button type="button" className="text-xs text-ember-deep" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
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
        <ItemSearch onPick={(i) => addItem(i)} placeholder="+ Add medicine from this bill" />
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-4">
          <p className="num text-sm text-muted">
            Bill total about <b className="text-xl text-ink">{rupee(Math.round(total * 100) / 100)}</b> incl. GST
          </p>
          <button
            type="button"
            className="btn btn-ember"
            disabled={!ok || busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await post<{ total: number }>("/pharmacy/purchases", {
                  ...head,
                  lines: lines.map((l) => ({ itemId: l.item.id, batch: l.batch, expiry: l.expiry, packs: Number(l.packs), freePacks: Number(l.freePacks || 0), ratePack: Number(l.ratePack), mrpPack: Number(l.mrpPack), discountPct: Number(l.discountPct || 0), gstRate: l.gstRate })),
                });
                toast(`Stock added · bill ${rupee(r.total)}`);
                pendingOrder = null;
                setLines([]);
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
            <li key={p.id} className="num flex flex-wrap justify-between gap-3 px-4 py-2.5">
              <span>
                <b>{p.supplier_name}</b> · {p.invoice_no} · {formatDateLong(p.invoice_date, "en")}
              </span>
              <span>
                {p.lines} items · <b>{rupee(p.total)}</b>
              </span>
            </li>
          ))}
          {list.data?.purchases.length === 0 && <li className="px-4 py-3 text-faint">No purchases yet</li>}
        </ul>
      </section>
      {supOpen && <SupplierSheet onClose={() => setSupOpen(false)} onSaved={(id) => (setSupOpen(false), sups.reload(), setHead((h) => ({ ...h, supplierId: id })))} />}
    </div>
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
                      const reason = prompt("Reason for cancelling this bill");
                      if (!reason || reason.trim().length < 3) return;
                      try {
                        await post(`/pharmacy/sales/${b.id}/cancel`, { reason });
                        toast("Bill cancelled, stock back");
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

function ReturnSheet({ saleId, onClose }: { saleId: string; onClose: () => void }) {
  const toast = useToast();
  const d = useAsync(() => get<{ sale: { number: string }; lines: { id: string; name: string; batch: string; qty: number; returned_qty: number; amount: number }[] }>(`/pharmacy/sales/${saleId}`), [saleId]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  return (
    <Sheet open onClose={onClose} title={`Return from ${d.data?.sale.number ?? ""}`}>
      {!d.data ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="space-y-3">
          {d.data.lines.map((l) => (
            <label key={l.id} className="flex items-center justify-between gap-3 text-sm">
              <span>
                <b>{l.name}</b> · {l.batch}
                <span className="block text-xs text-muted">
                  Sold {l.qty}
                  {l.returned_qty ? `, returned ${l.returned_qty}` : ""}
                </span>
              </span>
              <input className="input num !w-20 text-right" inputMode="numeric" placeholder="0" value={qty[l.id] || ""} onChange={(e) => setQty({ ...qty, [l.id]: Math.min(l.qty - l.returned_qty, Number(e.target.value.replace(/\D/g, "")) || 0) })} />
            </label>
          ))}
          <input className="input" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button
            type="button"
            className="btn btn-ember w-full"
            disabled={!Object.values(qty).some(Boolean)}
            onClick={async () => {
              try {
                const r = await post<{ number: string; total: number; refund: string }>(`/pharmacy/sales/${saleId}/return`, { lines: Object.entries(qty).filter(([, q]) => q > 0).map(([lineId, q]) => ({ lineId, qty: q })), reason: reason || undefined });
                toast(`Credit note ${r.number} · ${rupee(r.total)} ${r.refund === "bill" ? "taken off the visit bill" : "to refund in cash"}`);
                onClose();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              }
            }}
          >
            Make credit note & put back in stock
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
  const r = useAsync(() => get<{ rows: { hsn: string; gst_rate: number; qty: number; taxable: number; cgst: number; sgst: number; cnTaxable: number; netTaxable: number; netCgst: number; netSgst: number }[]; totals: { taxable: number; cgst: number; sgst: number }; purchases: { taxable: number | null; gst: number | null }; store: { gstin: string; storeName: string } }>(`/pharmacy/reports/gst?from=${from}&to=${to}`), [from, to]);
  if (!r.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-4">
      <p className="text-sm">
        <b>{r.data.store.storeName}</b> {r.data.store.gstin ? `· GSTIN ${r.data.store.gstin}` : "· GSTIN not set (Store & GST tab)"} · {from} to {to} · Outward supplies (B2C, intra-state)
      </p>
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
  const toast = useToast();
  const r = useAsync(() => get<{ batches: { id: string; name: string; strength: string; batch: string; expiry: string; qty: number; unit: string; cost_value: number; mrp_value: number; supplier_name: string | null; expired: boolean }[]; days: number }>("/pharmacy/reports/expiry"), []);
  if (!r.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">Batches expiring in the next {r.data.days} days, and already expired. Return near-expiry stock to the supplier in time.</p>
      <Table
        head={["Medicine", "Batch", "Expiry", "Qty", "Cost value", "Supplier", ""]}
        rows={r.data.batches.map((b) => [
          `${b.name} ${b.strength}`,
          b.batch,
          b.expired ? `${fmtExp(b.expiry)} (expired)` : fmtExp(b.expiry),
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
            if (!confirm("Remove every expired batch from stock?")) return;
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
  const s = useAsync(() => get<{ store: Record<string, string | number> }>("/pharmacy/settings"), []);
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
          await put("/pharmacy/settings", { ...v, lowStockDays: Number(v.lowStockDays) || 30, nearExpiryDays: Number(v.nearExpiryDays) || 90 });
          toast("Store details saved");
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), "error");
        }
      }}
    >
      {field("storeName", "Store name (on the bill)", undefined, "sm:col-span-2")}
      {field("address", "Address", undefined, "sm:col-span-2")}
      {field("phone", "Phone")}
      {field("gstin", "GSTIN", "15 characters, e.g. 05ABCDE1234F1Z5")}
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
