/**
 * Printable QR stickers (or Code 128 barcode stickers) for the strip and the box:
 *   /pharmacy/labels?purchase=<id>          every batch of a purchase
 *   /pharmacy/labels?batches=<id1,id2>      batches from the stock screen
 *   /pharmacy/labels?items=<id>&kind=strip  one medicine (no batch), only its strip or box label
 *   /pharmacy/labels?sel=<key>              the bulk print: medicines and copies chosen on the
 *                                           Stock tab, handed over in localStorage (too many for a link)
 *   ?print=1 opens the print dialog.
 *
 * Every row has a STRIP code and a BOX code (DK0000123, made by the server the first
 * time). A batch row prints Exp / batch, and scanning it sells exactly that batch;
 * a medicine row has no batch and the bill picks the batch (first expiry first).
 * The paper (label roll or A4 label sheet) and the style are remembered on this device.
 */
import { BarcodeLabel, type BarcodeLabelData, type LabelSize } from "@dsp/ui";
import { Info, Printer, Warning } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { Navigate } from "react-router";
import { PrintError } from "../components/PaperPicker";
import { kindTag, QrLabel, type QrLabelData } from "../components/QrLabel";
import { Skeleton, useAsync } from "../components/ui";
import { get, post } from "../lib/api";
import { loginPath, useAuth } from "../lib/auth";

export type LabelRow = {
  key: string;
  code: string;
  stripCode: string;
  boxCode: string;
  batchId: string | null;
  itemId: string;
  name: string;
  strength: string;
  form: string;
  packSize: number;
  unit: string;
  boxStrips: number;
  batch: string | null;
  expiry: string | null;
  mrpPack: number | null;
  mrpUnit: number | null;
  mrpBox: number | null;
  stock: number;
  suggestedCopies: number;
  suggestedStrips: number;
  suggestedBoxes: number;
  mfrCodes: { code: string; packUnits: number }[];
};
type LabelsResponse = { store: { name: string }; labels: LabelRow[] };

/** The bulk print selection, written by the Stock tab's "Print QR labels" sheet. */
export type LabelSelection = { mode: "batch" | "item"; items: { itemId: string; strips: number; boxes: number }[]; at: number };
const SEL_PREFIX = "dsp.labelSel.";
/** Keeps the selection for this device (a reload of the labels tab still works); old ones are dropped. */
export function saveLabelSelection(sel: Omit<LabelSelection, "at">) {
  const now = Date.now();
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (!k?.startsWith(SEL_PREFIX)) continue;
    try {
      if (now - (JSON.parse(localStorage.getItem(k) ?? "{}") as LabelSelection).at > 2 * 86400_000) localStorage.removeItem(k);
    } catch {
      localStorage.removeItem(k);
    }
  }
  const key = `${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  localStorage.setItem(SEL_PREFIX + key, JSON.stringify({ ...sel, at: now }));
  return key;
}
const readSelection = (key: string): LabelSelection | null => {
  try {
    return JSON.parse(localStorage.getItem(SEL_PREFIX + key) ?? "null") as LabelSelection | null;
  } catch {
    return null;
  }
};

type Paper = {
  id: string;
  label: string;
  size: LabelSize;
  /** A4 sheet layout; none = label roll, one label per page. */
  sheet?: { cols: number; rows: number; left: number; top: number; gapX: number; gapY: number };
};
export const LABEL_PAPERS: Paper[] = [
  { id: "roll50x25", label: "Label roll 50×25 mm", size: { w: 50, h: 25 } },
  { id: "roll38x25", label: "Label roll 38×25 mm", size: { w: 38, h: 25 } },
  // Avery L7651 / Novajet 65-up layout.
  { id: "a4-65", label: "A4 sheet 65 labels (38.1×21.2 mm)", size: { w: 38.1, h: 21.2 }, sheet: { cols: 5, rows: 13, left: 4.67, top: 10.7, gapX: 2.54, gapY: 0 } },
  // 24-up (3 × 8) layout.
  { id: "a4-24", label: "A4 sheet 24 labels (64×34 mm)", size: { w: 64, h: 34 }, sheet: { cols: 3, rows: 8, left: 6.5, top: 12.5, gapX: 2.5, gapY: 0 } },
];
const PAPER_KEY = "dsp.labelPaper";
const STYLE_KEY = "dsp.labelStyle";
const savedPaper = () => LABEL_PAPERS.find((p) => p.id === localStorage.getItem(PAPER_KEY)) ?? LABEL_PAPERS[0]!;
type Style = "qr" | "barcode";
const MAX = 200;
const clamp = (n: number) => Math.max(0, Math.min(MAX, Math.floor(Number(n) || 0)));

type Sticker = { style: Style; qr: QrLabelData; bar: BarcodeLabelData };
type Copies = Record<string, { strips: number; boxes: number }>;

function printCss(p: Paper) {
  const page = p.sheet ? "size: A4 portrait; margin: 0" : `size: ${p.size.w}mm ${p.size.h}mm; margin: 0`;
  return `
@page { ${page} }
@media print {
  html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; }
  .no-print { display: none !important; }
  .labels-print { padding: 0 !important; margin: 0 !important; gap: 0 !important; background: #fff !important; }
  .label-page { box-shadow: none !important; outline: none !important; margin: 0 !important; break-after: page; page-break-after: always; }
  .label-page:last-child { break-after: auto; page-break-after: auto; }
  .label-cell { outline: none !important; }
}`;
}

/**
 * Copies chosen per medicine on the Stock tab, spread over its batches (first expiry
 * first): each batch gets up to what it holds, the last one the rest. With the
 * suggested numbers this gives every batch exactly its own count.
 */
function spread(labels: LabelRow[], sel: LabelSelection): Copies {
  const want = new Map(sel.items.map((i) => [i.itemId, { strips: i.strips, boxes: i.boxes }]));
  const out: Copies = {};
  const byItem = new Map<string, LabelRow[]>();
  for (const l of labels) byItem.set(l.itemId, [...(byItem.get(l.itemId) ?? []), l]);
  for (const [itemId, rows] of byItem) {
    const w = want.get(itemId) ?? { strips: 0, boxes: 0 };
    let strips = w.strips;
    let boxes = w.boxes;
    rows.forEach((l, i) => {
      const last = i === rows.length - 1;
      const s = last ? strips : Math.min(strips, l.suggestedStrips);
      const b = last ? boxes : Math.min(boxes, l.suggestedBoxes);
      strips -= s;
      boxes -= b;
      out[l.key] = { strips: clamp(s), boxes: clamp(b) };
    });
  }
  return out;
}

export default function Labels() {
  const { user, loading, can } = useAuth();
  const q = new URLSearchParams(location.search);
  const purchase = q.get("purchase") ?? "";
  const batches = q.get("batches") ?? "";
  const items = q.get("items") ?? "";
  const onlyKind = q.get("kind") === "box" ? "box" : q.get("kind") === "strip" ? "strip" : null;
  const selKey = q.get("sel") ?? "";
  const sel = useMemo(() => (selKey ? readSelection(selKey) : null), [selKey]);
  const allowed = Boolean(user && can("pharmacy.manage"));
  const r = useAsync<LabelsResponse | null>(() => {
    if (!allowed) return Promise.resolve(null);
    if (purchase) return get<LabelsResponse>(`/barcodes/labels?purchase=${encodeURIComponent(purchase)}`);
    if (batches) return get<LabelsResponse>(`/barcodes/labels?batches=${encodeURIComponent(batches)}`);
    if (items) return get<LabelsResponse>(`/barcodes/labels?items=${encodeURIComponent(items)}&mode=${q.get("mode") === "batch" ? "batch" : "item"}`);
    if (sel) return post<LabelsResponse>("/barcodes/labels", { itemIds: sel.items.map((i) => i.itemId), mode: sel.mode });
    return Promise.resolve(null);
  }, [purchase, batches, items, selKey, allowed]);
  const hasSource = Boolean(purchase || batches || items || sel);
  const [paper, setPaperState] = useState<Paper>(savedPaper);
  const setPaper = (p: Paper) => {
    setPaperState(p);
    localStorage.setItem(PAPER_KEY, p.id);
  };
  const [style, setStyleState] = useState<Style>(() => (localStorage.getItem(STYLE_KEY) === "barcode" ? "barcode" : "qr"));
  const setStyle = (s: Style) => {
    setStyleState(s);
    localStorage.setItem(STYLE_KEY, s);
  };
  const [copies, setCopies] = useState<Copies>({});
  const [skip, setSkip] = useState(0);

  const suggested = (l: LabelRow) => ({ strips: onlyKind === "box" ? 0 : l.suggestedStrips, boxes: onlyKind === "strip" ? 0 : l.suggestedBoxes });
  useEffect(() => {
    if (!r.data) return;
    setCopies(sel ? spread(r.data.labels, sel) : Object.fromEntries(r.data.labels.map((l) => [l.key, suggested(l)])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.data]);
  const ready = Boolean(r.data) && Object.keys(copies).length > 0;
  useEffect(() => {
    if (ready && q.get("print")) setTimeout(() => print(), 500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const stickers = useMemo<Sticker[]>(() => {
    if (!r.data) return [];
    const out: Sticker[] = [];
    const store = r.data.store.name;
    for (const l of r.data.labels) {
      const c = copies[l.key] ?? { strips: 0, boxes: 0 };
      for (const kind of ["strip", "box"] as const) {
        const code = kind === "strip" ? l.stripCode : l.boxCode;
        const mrp = kind === "strip" ? l.mrpPack : l.mrpBox;
        const qr: QrLabelData = { code, kind, name: l.name, strength: l.strength, mrp, expiry: l.expiry, batch: l.batch, boxStrips: l.boxStrips, form: l.form, packSize: l.packSize, unit: l.unit, store };
        const bar: BarcodeLabelData = {
          code,
          name: l.name,
          strength: l.strength,
          batch: l.batch ?? undefined,
          expiry: l.expiry ?? undefined,
          mrpPack: mrp,
          mrpUnit: kind === "strip" ? l.mrpUnit : null,
          packSize: kind === "strip" ? l.packSize : undefined,
          unit: l.unit,
          store,
          tag: kindTag(qr),
        };
        const n = kind === "strip" ? c.strips : c.boxes;
        for (let i = 0; i < n; i++) out.push({ style, qr, bar });
      }
    }
    return out;
  }, [r.data, copies, style]);

  if (!loading && !user) return <Navigate to={loginPath()} replace />;
  if (!loading && user && !allowed) return <PrintError message="Labels need pharmacy access." />;
  if (!hasSource) return <PrintError message={selKey ? "This label list is no longer on this device. Choose the medicines again on the Stock tab." : "Open labels from a purchase or from the stock list."} />;
  if (r.error) return <PrintError message={r.error} onRetry={r.reload} />;
  if (!r.data) return <Skeleton className="m-6 h-96" />;

  const labels = r.data.labels;
  const perSheet = paper.sheet ? paper.sheet.cols * paper.sheet.rows : 1;
  const skipN = paper.sheet ? Math.min(skip, perSheet - 1) : 0;
  const total = stickers.length;
  const pages = paper.sheet ? Math.ceil((total + skipN) / perSheet) : total;
  const setAll = (fn: (l: LabelRow) => { strips: number; boxes: number }) => setCopies(Object.fromEntries(labels.map((l) => [l.key, fn(l)])));
  const setOne = (key: string, k: "strips" | "boxes", v: string) => setCopies((c) => ({ ...c, [key]: { ...(c[key] ?? { strips: 0, boxes: 0 }), [k]: clamp(Number(v)) } }));
  const counts = Object.values(copies).reduce((s, c) => ({ strips: s.strips + c.strips, boxes: s.boxes + c.boxes }), { strips: 0, boxes: 0 });

  return (
    <div className="min-h-dvh bg-paper-2 px-3 py-6 print:bg-white print:p-0">
      <style>{printCss(paper)}</style>
      <div className="no-print mx-auto mb-5 max-w-4xl space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="mr-auto text-2xl font-semibold">{style === "qr" ? "QR labels" : "Barcode labels"}</h1>
          <div className="flex rounded-xl bg-card p-1 ring-1 ring-rule" role="radiogroup" aria-label="Label style">
            {(
              [
                ["qr", "QR"],
                ["barcode", "Barcode"],
              ] as const
            ).map(([k, t]) => (
              <button key={k} type="button" role="radio" aria-checked={style === k} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${style === k ? "bg-ink text-paper" : "text-muted"}`} onClick={() => setStyle(k)}>
                {t}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm text-muted">
            Paper
            <select className="input !min-h-10 !w-auto" value={paper.id} onChange={(e) => setPaper(LABEL_PAPERS.find((p) => p.id === e.target.value)!)}>
              {LABEL_PAPERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          {paper.sheet && (
            <label className="flex items-center gap-2 text-sm text-muted" title="For a part-used sheet: leave this many labels at the start empty">
              Skip first
              <input className="input num !min-h-10 !w-20" type="number" min={0} max={perSheet - 1} value={skip} onChange={(e) => setSkip(Math.max(0, Math.min(perSheet - 1, Math.floor(Number(e.target.value) || 0))))} />
            </label>
          )}
          <button type="button" className="btn btn-primary" onClick={() => print()} disabled={!total}>
            <Printer size={18} /> Print {total} {total === 1 ? "label" : "labels"}
          </button>
        </div>
        <p className="flex items-start gap-2 rounded-xl bg-sky-soft px-3 py-2 text-sm text-ink-2">
          <Info size={18} className="mt-0.5 shrink-0 text-sky" />
          {paper.sheet ? (
            <span>
              In the print window choose <b>Margins: None</b> and <b>Scale: 100 %</b> (not “Fit to page”), so the labels line up with the sheet. {pages} {pages === 1 ? "sheet" : "sheets"}.
            </span>
          ) : (
            <span>
              Thermal label printers (TSC, Zebra, TVS, Honeywell) print fine from here: set the label size <b>{paper.size.w} × {paper.size.h} mm</b> in the printer driver (Printing preferences, then Page setup or Stock), then in the print window pick that printer, <b>Margins: None</b>, <b>Scale: 100 %</b>, and untick “Headers and footers”. One label per page.
            </span>
          )}
        </p>
        <p className="text-sm text-muted">
          Stick the <b>STRIP</b> label on each strip and the <b>BOX</b> label on the box: scanning a box adds the whole box to the bill. {counts.strips} strip + {counts.boxes} box labels.
        </p>
        <div className="card divide-y divide-rule">
          <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm text-muted">
            <span className="mr-auto">{labels.length} {labels.length === 1 ? "row" : "rows"} · copies</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAll((l) => suggested(l))}>
              As bought / in stock
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAll(() => ({ strips: 1, boxes: 1 }))}>
              1 each
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAll((l) => ({ strips: copies[l.key]?.strips ?? l.suggestedStrips, boxes: 0 }))}>
              No box labels
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAll((l) => (l.mfrCodes.length ? { strips: 0, boxes: 0 } : (copies[l.key] ?? suggested(l))))}>
              None where a company barcode exists
            </button>
          </div>
          {labels.map((l) => (
            <div key={l.key} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  {l.name} {l.strength && <span className="font-normal text-muted">{l.strength}</span>}
                </p>
                <p className="num text-sm text-muted">
                  {l.batch ? `Batch ${l.batch} · Exp ${l.expiry ? `${l.expiry.slice(5, 7)}/${l.expiry.slice(2, 4)}` : "—"}` : "No batch (any batch at billing)"}
                  {l.mrpPack != null ? ` · MRP ₹${l.mrpPack.toFixed(2)}` : " · no MRP yet"}
                  {l.packSize > 1 ? ` / ${l.packSize} ${l.unit}` : ""} · box of {l.boxStrips}
                </p>
                <p className="num text-xs text-faint">
                  Strip <span className="font-mono">{l.stripCode}</span> · Box <span className="font-mono">{l.boxCode}</span>
                </p>
                {l.mfrCodes.length > 0 && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-amber">
                    <Warning size={14} weight="fill" /> Company barcode already linked ({l.mfrCodes.map((m) => m.code).join(", ")}): labels may not be needed.
                  </p>
                )}
              </div>
              <label className="flex items-center gap-2 text-sm text-muted">
                Strip
                <input className="input num !min-h-10 !w-20" type="number" min={0} max={MAX} value={copies[l.key]?.strips ?? 0} onChange={(e) => setOne(l.key, "strips", e.target.value)} aria-label={`Strip labels of ${l.name} ${l.batch ?? ""}`} />
              </label>
              <label className="flex items-center gap-2 text-sm text-muted">
                Box
                <input className="input num !min-h-10 !w-20" type="number" min={0} max={MAX} value={copies[l.key]?.boxes ?? 0} onChange={(e) => setOne(l.key, "boxes", e.target.value)} aria-label={`Box labels of ${l.name} ${l.batch ?? ""}`} />
              </label>
            </div>
          ))}
        </div>
        <p className="text-sm text-muted">Preview (actual size):</p>
      </div>
      <div className="labels-print mx-auto flex max-w-full flex-col items-center gap-4 overflow-x-auto print:block print:overflow-visible">
        {paper.sheet ? <Sheets stickers={stickers} paper={paper} skip={skipN} /> : <Roll stickers={stickers} paper={paper} />}
        {!total && <p className="no-print text-sm text-muted">No copies chosen.</p>}
      </div>
    </div>
  );
}

function One({ s, size }: { s: Sticker; size: LabelSize }) {
  return s.style === "qr" ? <QrLabel label={s.qr} size={size} /> : <BarcodeLabel label={s.bar} size={size} />;
}

function Roll({ stickers, paper }: { stickers: Sticker[]; paper: Paper }) {
  return (
    <>
      {stickers.map((s, i) => (
        <div key={i} className="label-page bg-white shadow-sm outline outline-1 outline-black/10" style={{ width: `${paper.size.w}mm`, height: `${paper.size.h}mm`, overflow: "hidden" }}>
          <One s={s} size={paper.size} />
        </div>
      ))}
    </>
  );
}

function Sheets({ stickers, paper, skip }: { stickers: Sticker[]; paper: Paper; skip: number }) {
  const g = paper.sheet!;
  const per = g.cols * g.rows;
  const cells: (Sticker | null)[] = [...Array<null>(skip).fill(null), ...stickers];
  const sheets: (Sticker | null)[][] = [];
  for (let i = 0; i < cells.length; i += per) sheets.push(cells.slice(i, i + per));
  return (
    <>
      {sheets.map((sheet, si) => (
        <div key={si} className="label-page relative shrink-0 bg-white shadow-sm" style={{ width: "210mm", height: "297mm", overflow: "hidden" }}>
          {sheet.map((s, k) => {
            const col = k % g.cols;
            const row = Math.floor(k / g.cols);
            return (
              <div
                key={k}
                className="label-cell absolute outline outline-1 outline-black/5"
                style={{ left: `${g.left + col * (paper.size.w + g.gapX)}mm`, top: `${g.top + row * (paper.size.h + g.gapY)}mm`, width: `${paper.size.w}mm`, height: `${paper.size.h}mm` }}
              >
                {s && <One s={s} size={paper.size} />}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}
