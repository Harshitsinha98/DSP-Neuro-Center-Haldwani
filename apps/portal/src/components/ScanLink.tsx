/**
 * Scanning in the pharmacy: the medicine search box, the medicine form, the
 * scan lookup, the "Ready for scanner · Camera · Phone" strip, and the sheet
 * that links an unknown barcode to a medicine (ScanLink).
 *
 * These live together (and PharmacyBill re-exports ItemSearch / PhItem) so the
 * bill sheet, purchase entry and stock screens can all use them without
 * importing each other in a circle.
 */
import { Barcode, Camera, MagnifyingGlass, Plus } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { ApiError, get, post, put } from "../lib/api";
import { useAuth } from "../lib/auth";
import { looksLikeCode, playBeep, useBarcodeScanner } from "../lib/scanner";
import { CameraScanSheet } from "./CameraScan";
import { PhoneScannerButton } from "./PhoneScanner";
import { Field, Sheet, Toggle, useToast } from "./ui";

export type PhItem = {
  id: string;
  name: string;
  generic: string;
  strength: string;
  form: string;
  packSize: number;
  unit: string;
  hsn: string;
  gstRate: number;
  mrp: number | null;
  schedule: string;
  stock: number;
  nextExpiry: string | null;
  reorderLevel: number;
  manufacturer: string;
  rack: string;
  active: boolean;
  /** Strips (packs) in one box: a BOX label adds packSize × boxStrips units. */
  boxStrips: number;
  createdAt?: string;
  /** Only in the stock list: a company barcode is linked. */
  hasCompanyCode?: boolean;
};

export const FORMS = ["tablet", "capsule", "syrup", "suspension", "injection", "cream", "ointment", "gel", "drops", "powder", "inhaler", "other"];
/** Counting unit for each form, so stock reads "40 cap" or "3 bottle". */
export const UNIT_FOR: Record<string, string> = { tablet: "tab", capsule: "cap", syrup: "bottle", suspension: "bottle", injection: "vial", cream: "tube", ointment: "tube", gel: "tube", drops: "bottle", powder: "sachet", inhaler: "inhaler", other: "unit" };
/** "strip" for tablets and capsules, "pack" for the rest. */
export const packWord = (form: string) => (form === "tablet" || form === "capsule" ? "strip" : "pack");
export const fmtExp = (e: string | null | undefined) => (e ? `${e.slice(5, 7)}/${e.slice(2, 4)}` : "—");

// ─── Scan lookup ──────────────────────────────────────────────────────────

export type ScanBatch = { id: string; batch: string; expiry: string; qty: number; mrpUnit: number; gstRate: number; costUnit?: number; expired: boolean; sellable: boolean };
export type ScanResult = {
  parsed: { kind: "own" | "gtin" | "gs1" | "text"; code: string; gtin: string | null; batch: string | null; expiry: string | null; serial: string | null };
  match: "batch" | "item" | "none";
  item: PhItem | null;
  /** Our own sticker's batch, or the batch whose number the GS1 / labelled code carries. */
  batch: ScanBatch | null;
  /** Units one scan adds (one strip unless the code was linked as a box). */
  packUnits: number | null;
  source: "mfr" | "own" | null;
  /** Our own label: STRIP or BOX (null for a company barcode). */
  kind: "strip" | "box" | null;
  /** The medicine's batches in stock. */
  batches: ScanBatch[];
};
export const lookupScan = (raw: string) => get<ScanResult>(`/pharmacy/scan?code=${encodeURIComponent(raw)}`);

/** What one scan added, for the toast: "1 strip", "1 box (10 strips)", "30 tab". */
export function scanAmount(item: Pick<PhItem, "form" | "packSize" | "unit" | "boxStrips">, units: number, kind: ScanResult["kind"]) {
  const word = packWord(item.form);
  const pack = Math.max(1, item.packSize);
  if (kind === "box" || (units > pack && units % pack === 0 && units / pack === item.boxStrips)) return `1 box (${units / pack} ${word}s)`;
  if (units === pack) return `1 ${word}`;
  if (units % pack === 0) return `${units / pack} ${word}s`;
  return `${units} ${item.unit}`;
}

/** A phone or tablet (touch screen, no mouse): the camera is the scanner there. */
export function useTouchFirst() {
  const q = "(pointer: coarse) and (hover: none)";
  const [touch, setTouch] = useState(() => typeof matchMedia === "function" && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia(q);
    const on = () => setTouch(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return touch;
}

/** Why a scanned medicine can't go on a bill, or null. */
export function saleProblem(r: Pick<ScanResult, "item" | "batch" | "batches">): string | null {
  const it = r.item;
  if (!it) return "Unknown barcode";
  const name = `${it.name} ${it.strength}`.trim();
  if (!it.active) return `${name} is marked "not in use"`;
  if (it.schedule === "X") return `${name} is Schedule X and can't be billed here`;
  const b = r.batch;
  if (b) {
    if (b.expired) return `Batch ${b.batch} of ${name} expired ${fmtExp(b.expiry)}. Take it off the shelf.`;
    if (!b.sellable) return `Batch ${b.batch} of ${name} expires this month and is not sold. Give another strip.`;
    if (b.qty <= 0) return `Batch ${b.batch} of ${name} shows no stock. Check the purchase entry.`;
    return null;
  }
  const units = r.batches.filter((x) => x.sellable).reduce((s, x) => s + x.qty, 0);
  if (units > 0) return null;
  return r.batches.length ? `Only near-expiry stock of ${name} (expires this month). Take it off the shelf.` : `${name} is out of stock`;
}

// ─── Medicine search box ──────────────────────────────────────────────────

export function ItemSearch({ onPick, onCode, placeholder = "Search medicine by brand or salt", autoFocus = false }: { onPick: (i: PhItem) => void; onCode?: (raw: string) => void; placeholder?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<PhItem[]>([]);
  const [hi, setHi] = useState(0);
  useEffect(() => {
    if (q.trim().length < 2 || (onCode && looksLikeCode(q))) return setList([]);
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
          else if (e.key === "Enter") {
            e.preventDefault();
            // A typed (or slowly scanned) barcode / DK code: look it up instead of searching names.
            if (onCode && looksLikeCode(q)) {
              onCode(q.trim());
              setQ("");
              setList([]);
            } else pick(list[hi]);
          }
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

// ─── Scanner strip ────────────────────────────────────────────────────────

/**
 * "Ready for scanner · Camera · Phone": the USB / 2D scanner works anywhere on the screen; camera and phone feed the same `onCode`.
 * On a phone the camera comes first as one big button (it keeps scanning until Done); the scanner hint stays, smaller.
 * `once`: the camera closes after one read (the counter page, where the read opens a bill with its own camera).
 * `startCamera`: the code that opened this screen; the camera opens at once and doesn't read that strip again
 * (a bill started by a camera scan on a phone carries on scanning).
 */
export function ScanTools({ onCode, label = "Pharmacy counter", hint = "scan a strip or box", last, once = false, startCamera }: { onCode: (raw: string) => void; label?: string; hint?: string; last?: string | null; once?: boolean; startCamera?: string }) {
  const [cam, setCam] = useState(Boolean(startCamera));
  const touch = useTouchFirst();
  if (touch)
    return (
      <div className="space-y-1.5 rounded-2xl bg-sage-soft/60 p-2">
        <button type="button" className="btn btn-primary h-14 w-full text-base" onClick={() => setCam(true)}>
          <Camera size={22} weight="fill" /> Scan with camera
        </button>
        <div className="flex items-center gap-2 px-1 text-xs text-muted">
          <Barcode size={14} className="shrink-0 text-sage" />
          {/* Wraps instead of one long line: a nowrap line would make the phone page wider than the screen. */}
          <span className="line-clamp-2 min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">{last ? <span className="num">Last: {last}</span> : `Scanner also works · ${hint}`}</span>
          <PhoneScannerButton onCode={onCode} label={label} />
        </div>
        <CameraScanSheet open={cam} onClose={() => setCam(false)} onCode={onCode} title="Scan medicine" continuous={!once} ignore={startCamera} />
      </div>
    );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-sage-soft/60 px-3 py-2 text-sm">
      <span className="flex items-center gap-2 font-semibold text-sage">
        <span className="relative flex size-2.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-sage opacity-60" />
          <span className="relative inline-flex size-2.5 rounded-full bg-sage" />
        </span>
        <Barcode size={18} /> Ready for scanner
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted">{last ? <span className="num">Last: {last}</span> : hint}</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCam(true)}>
        <Camera size={16} /> Camera
      </button>
      <PhoneScannerButton onCode={onCode} label={label} />
      <CameraScanSheet open={cam} onClose={() => setCam(false)} onCode={onCode} title="Scan medicine" continuous={!once} ignore={startCamera} />
    </div>
  );
}

// ─── Medicine form ────────────────────────────────────────────────────────

/** Add or edit a medicine. A scanner scan while it is open fills the barcode field. */
export function ItemSheet({ item, barcode = "", onClose, onSaved }: { item: PhItem | null; barcode?: string; onClose: () => void; onSaved: (id: string) => void }) {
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
    boxStrips: item?.boxStrips ?? 10,
  });
  const [code, setCode] = useState(barcode);
  const set = (k: keyof typeof f, v: unknown) => setF({ ...f, [k]: v });
  // On top of whatever screen is behind: a scan goes into this form.
  useBarcodeScanner((raw) => setCode(raw));
  return (
    <Sheet open onClose={onClose} title={item ? `Edit ${item.name}` : "Add medicine"} wide>
      <form
        className="grid gap-3 sm:grid-cols-6"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const body = { ...f, barcodes: code.trim() ? [code.trim()] : [] };
            let id = item?.id ?? "";
            if (item) await put(`/pharmacy/items/${item.id}`, body);
            else id = (await post<{ id: string }>("/pharmacy/items", body)).id;
            toast("Saved");
            onSaved(id);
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
        <Field label={`${packWord(f.form) === "strip" ? "Strips" : "Packs"} / box`} hint="BOX label" className="sm:col-span-1">
          <input className="input num" inputMode="numeric" value={f.boxStrips} onChange={(e) => set("boxStrips", Math.min(1000, Number(e.target.value.replace(/\D/g, "")) || 1))} />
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
        <Field label="Rack" className="sm:col-span-1">
          <input className="input" value={f.rack} onChange={(e) => set("rack", e.target.value)} />
        </Field>
        <div className="sm:col-span-2 sm:pt-6">
          <Toggle checked={f.active} onChange={(v) => set("active", v)} label="In use" />
        </div>
        <Field label={item ? "Add a company barcode" : "Company barcode"} hint="Scan the strip or box, or type the number under the bars" className="sm:col-span-6">
          <input className="input num font-mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Optional" autoComplete="off" spellCheck={false} />
        </Field>
        <p className="text-xs text-faint sm:col-span-6">Stock is not entered here. After saving, click the stock number to add stock, or use Purchase entry for a distributor bill.</p>
        <button type="submit" className="btn btn-primary sm:col-span-6">
          Save medicine
        </button>
      </form>
    </Sheet>
  );
}

// ─── Link an unknown barcode ──────────────────────────────────────────────

/**
 * "New barcode — which medicine is this?" Pick the medicine (or create it), say
 * how many units one scan is, save the link, then the screen that asked carries
 * on with the item (adds it to the bill / purchase / count).
 */
export function ScanLink({ raw, onClose, onLinked }: { raw: string; onClose: () => void; onLinked: (item: PhItem, packUnits: number) => void }) {
  const toast = useToast();
  const admin = useAuth().user?.role === "admin";
  const [item, setItem] = useState<PhItem | null>(null);
  const [mode, setMode] = useState<"pack" | "box" | "custom">("pack");
  const [boxOf, setBoxOf] = useState("10");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [taken, setTaken] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const shown = raw.replace(/\u001d/g, "␝");
  // Another scan while this is open would otherwise type into the search box.
  useBarcodeScanner(() => (playBeep(false), toast("Link this barcode first, then scan the next one", "error")), { enabled: !creating });
  const packUnits = !item ? 0 : mode === "pack" ? 0 : mode === "box" ? (Number(boxOf) || 1) * item.packSize : Number(custom) || 0;
  const unitsPerScan = item ? packUnits || item.packSize : 0;

  async function save(replace = false) {
    if (!item) return;
    setBusy(true);
    try {
      await post("/pharmacy/barcodes", { code: raw, itemId: item.id, packUnits, replace });
      toast(`Barcode linked to ${item.name}`);
      onLinked(item, unitsPerScan);
    } catch (e) {
      if (e instanceof ApiError && e.code === "barcode_taken") setTaken(e.message);
      else toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  }

  if (creating) {
    return (
      <ItemSheet
        item={null}
        barcode={raw}
        onClose={() => setCreating(false)}
        onSaved={async (id) => {
          try {
            const r = await get<{ item: PhItem }>(`/pharmacy/items/${id}`);
            onLinked(r.item, r.item.packSize);
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), "error");
            onClose();
          }
        }}
      />
    );
  }

  return (
    <Sheet open onClose={onClose} title="New barcode">
      <div className="space-y-4">
        <div className="rounded-2xl bg-paper-2 px-4 py-3">
          <p className="num font-mono text-lg break-all">{shown}</p>
          <p className="text-sm text-muted">This code is not linked to a medicine yet. Which medicine is this?</p>
        </div>
        {item ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-card p-3 ring-1 ring-rule">
            <span>
              <b>{item.name}</b> <span className="text-muted">{item.strength}</span>
              <span className="block text-xs text-muted">
                {item.packSize} {item.unit} per {packWord(item.form)} · stock {item.stock} {item.unit}
              </span>
            </span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => (setItem(null), setTaken(null))}>
              Change
            </button>
          </div>
        ) : (
          <ItemSearch onPick={(i) => (setItem(i), setTaken(null))} placeholder="Search the medicine by brand or salt" autoFocus />
        )}
        {item && (
          <fieldset>
            <legend className="label">One scan of this code is</legend>
            <div className="space-y-2 text-sm">
              <label className="flex items-center gap-2">
                <input type="radio" checked={mode === "pack"} onChange={() => setMode("pack")} />1 {packWord(item.form)} ({item.packSize} {item.unit})
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={mode === "box"} onChange={() => setMode("box")} />1 box of
                <input className="input num !min-h-8 !w-16 text-right" inputMode="numeric" value={boxOf} onFocus={() => setMode("box")} onChange={(e) => setBoxOf(e.target.value.replace(/\D/g, ""))} />
                {packWord(item.form)}s
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={mode === "custom"} onChange={() => setMode("custom")} />
                <input className="input num !min-h-8 !w-20 text-right" inputMode="numeric" value={custom} onFocus={() => setMode("custom")} onChange={(e) => setCustom(e.target.value.replace(/\D/g, ""))} />
                {item.unit} (custom)
              </label>
            </div>
          </fieldset>
        )}
        {taken && (
          <div className="rounded-2xl bg-amber-soft px-4 py-3 text-sm text-amber">
            <p className="font-semibold">{taken}</p>
            {admin ? (
              <button type="button" className="btn btn-ghost btn-sm mt-2" disabled={busy} onClick={() => save(true)}>
                Move it to {item?.name}
              </button>
            ) : (
              <p className="mt-1">Only the admin can move a barcode to another medicine.</p>
            )}
          </div>
        )}
        <button type="button" className="btn btn-primary w-full" disabled={!item || busy || (mode === "custom" && !Number(custom))} onClick={() => save()}>
          <Barcode size={18} /> {busy ? "Saving…" : item ? `Link and add ${unitsPerScan} ${item.unit}` : "Pick the medicine first"}
        </button>
        <button type="button" className="btn btn-ghost w-full" onClick={() => setCreating(true)}>
          <Plus size={16} /> Not in the list: create a new medicine
        </button>
      </div>
    </Sheet>
  );
}
