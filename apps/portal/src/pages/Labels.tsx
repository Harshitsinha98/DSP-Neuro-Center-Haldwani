/**
 * Printable barcode stickers for packs without a company barcode:
 * /pharmacy/labels?purchase=<id> or ?batches=<id1,id2> (?print=1 opens the print dialog).
 *
 * Each batch gets its own code (DK0000123) the first time its labels are opened;
 * scanning it at the counter picks that exact batch (MRP and expiry). The paper
 * (label roll or A4 label sheet) is remembered on this device.
 */
import { BarcodeLabel, type BarcodeLabelData, type LabelSize } from "@dsp/ui";
import { Info, Printer, Warning } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { Navigate } from "react-router";
import { PrintError } from "../components/PaperPicker";
import { Skeleton, useAsync } from "../components/ui";
import { get } from "../lib/api";
import { loginPath, useAuth } from "../lib/auth";

type Label = {
  code: string;
  batchId: string;
  itemId: string;
  name: string;
  strength: string;
  form: string;
  packSize: number;
  unit: string;
  batch: string;
  expiry: string;
  mrpPack: number;
  mrpUnit: number;
  stock: number;
  suggestedCopies: number;
  mfrCodes: { code: string; packUnits: number }[];
};
type LabelsResponse = { store: { name: string }; labels: Label[] };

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
const savedPaper = () => LABEL_PAPERS.find((p) => p.id === localStorage.getItem(PAPER_KEY)) ?? LABEL_PAPERS[0]!;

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

export default function Labels() {
  const { user, loading, can } = useAuth();
  const q = new URLSearchParams(location.search);
  const purchase = q.get("purchase") ?? "";
  const batches = q.get("batches") ?? "";
  const path = purchase ? `/barcodes/labels?purchase=${encodeURIComponent(purchase)}` : batches ? `/barcodes/labels?batches=${encodeURIComponent(batches)}` : "";
  const allowed = Boolean(user && can("pharmacy.manage"));
  const r = useAsync(() => (allowed && path ? get<LabelsResponse>(path) : Promise.resolve(null)), [path, allowed]);
  const [paper, setPaperState] = useState<Paper>(savedPaper);
  const setPaper = (p: Paper) => {
    setPaperState(p);
    localStorage.setItem(PAPER_KEY, p.id);
  };
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [skip, setSkip] = useState(0);

  useEffect(() => {
    if (!r.data) return;
    setCopies(Object.fromEntries(r.data.labels.map((l) => [l.batchId, l.suggestedCopies])));
  }, [r.data]);
  const ready = Boolean(r.data) && Object.keys(copies).length > 0;
  useEffect(() => {
    if (ready && q.get("print")) setTimeout(() => print(), 500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const stickers = useMemo<BarcodeLabelData[]>(() => {
    if (!r.data) return [];
    const out: BarcodeLabelData[] = [];
    for (const l of r.data.labels) {
      const n = copies[l.batchId] ?? 0;
      const d: BarcodeLabelData = { code: l.code, name: l.name, strength: l.strength, batch: l.batch, expiry: l.expiry, mrpPack: l.mrpPack, mrpUnit: l.mrpUnit, packSize: l.packSize, unit: l.unit, store: r.data.store.name };
      for (let i = 0; i < n; i++) out.push(d);
    }
    return out;
  }, [r.data, copies]);

  if (!loading && !user) return <Navigate to={loginPath()} replace />;
  if (!loading && user && !allowed) return <PrintError message="Barcode labels need pharmacy access." />;
  if (!path) return <PrintError message="Open labels from a purchase or from the stock list." />;
  if (r.error) return <PrintError message={r.error} onRetry={r.reload} />;
  if (!r.data) return <Skeleton className="m-6 h-96" />;

  const perSheet = paper.sheet ? paper.sheet.cols * paper.sheet.rows : 1;
  const skipN = paper.sheet ? Math.min(skip, perSheet - 1) : 0;
  const total = stickers.length;
  const pages = paper.sheet ? Math.ceil((total + skipN) / perSheet) : total;
  const setAll = (fn: (l: Label) => number) => setCopies(Object.fromEntries(r.data!.labels.map((l) => [l.batchId, fn(l)])));

  return (
    <div className="min-h-dvh bg-paper-2 px-3 py-6 print:bg-white print:p-0">
      <style>{printCss(paper)}</style>
      <div className="no-print mx-auto mb-5 max-w-4xl space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="mr-auto text-2xl font-semibold">Barcode labels</h1>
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
        <div className="card divide-y divide-rule">
          <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm text-muted">
            <span className="mr-auto">Copies per batch</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAll((l) => l.suggestedCopies)}>
              As bought / in stock
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAll(() => 1)}>
              1 each
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAll((l) => (l.mfrCodes.length ? 0 : (copies[l.batchId] ?? l.suggestedCopies)))}>
              None where a company barcode exists
            </button>
          </div>
          {r.data.labels.map((l) => (
            <div key={l.batchId} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  {l.name} {l.strength && <span className="font-normal text-muted">{l.strength}</span>}
                </p>
                <p className="text-sm text-muted">
                  Batch {l.batch} · Exp {l.expiry.slice(5, 7)}/{l.expiry.slice(2, 4)} · MRP ₹{l.mrpPack.toFixed(2)}
                  {l.packSize > 1 ? ` / ${l.packSize} ${l.unit}` : ""} · <span className="font-mono">{l.code}</span>
                </p>
                {l.mfrCodes.length > 0 && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-amber">
                    <Warning size={14} weight="fill" /> Company barcode already linked ({l.mfrCodes.map((m) => m.code).join(", ")}): labels may not be needed.
                  </p>
                )}
              </div>
              <label className="flex items-center gap-2 text-sm text-muted">
                Copies
                <input
                  className="input num !min-h-10 !w-20"
                  type="number"
                  min={0}
                  max={200}
                  value={copies[l.batchId] ?? 0}
                  onChange={(e) => setCopies((c) => ({ ...c, [l.batchId]: Math.max(0, Math.min(200, Math.floor(Number(e.target.value) || 0))) }))}
                  aria-label={`Copies of ${l.name} ${l.batch}`}
                />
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

function Roll({ stickers, paper }: { stickers: BarcodeLabelData[]; paper: Paper }) {
  return (
    <>
      {stickers.map((s, i) => (
        <div key={i} className="label-page bg-white shadow-sm outline outline-1 outline-black/10" style={{ width: `${paper.size.w}mm`, height: `${paper.size.h}mm`, overflow: "hidden" }}>
          <BarcodeLabel label={s} size={paper.size} />
        </div>
      ))}
    </>
  );
}

function Sheets({ stickers, paper, skip }: { stickers: BarcodeLabelData[]; paper: Paper; skip: number }) {
  const g = paper.sheet!;
  const per = g.cols * g.rows;
  const cells: (BarcodeLabelData | null)[] = [...Array<null>(skip).fill(null), ...stickers];
  const sheets: (BarcodeLabelData | null)[][] = [];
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
                {s && <BarcodeLabel label={s} size={paper.size} />}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}
