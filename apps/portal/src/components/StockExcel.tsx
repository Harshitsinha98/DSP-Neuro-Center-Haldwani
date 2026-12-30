/**
 * Pharmacy stock by Excel, the owner's simple flow: one sheet with three
 * choices: download the stock as Excel (also the backup and the template),
 * import from Excel (add to the stock, or replace all stock), and clear the
 * stock (admin: all to zero, or delete the medicine list).
 *
 * Stock in the file is in STRIPS (packs) plus loose tablets; the server turns
 * it into units (tablets) with the medicine's pack size.
 */
import { istNow } from "@dsp/shared";
import { ArrowLeft, CheckCircle, DownloadSimple, FileArrowUp, FileXls, QrCode, Trash, Warning } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";
import { rupee } from "./PharmacyBill";
import { FORMS, UNIT_FOR } from "./ScanLink";
import { Hi, Sheet, Skeleton, useAsync, useDialog, useToast } from "./ui";

// ─── The columns (template order) ─────────────────────────────────────────

type ColKey = "name" | "batch" | "expiry" | "strips" | "mrp" | "generic" | "strength" | "form" | "packSize" | "boxStrips" | "gstRate" | "hsn" | "manufacturer" | "costPack" | "schedule" | "rack" | "reorder" | "loose" | "barcode";
type Col = { key: ColKey; head: string; group: "required" | "stock" | "recommended"; what: string; aliases: string[] };

/**
 * What the Excel must contain, shown on screen, in the template's "How to fill"
 * sheet and in docs/SETUP.md 4l. Headers are matched without case; extra
 * columns are ignored. `aliases` are other names the same column may have
 * (Marg and other billing exports).
 */
export const STOCK_COLUMNS: Col[] = [
  { key: "name", head: "Name", group: "required", what: 'Medicine name as on the strip, e.g. "Pregabid 75"', aliases: ["name", "item", "item name", "product", "product name", "medicine", "medicine name", "brand", "brand name", "item description", "description", "particulars"] },
  { key: "batch", head: "Batch", group: "stock", what: "Batch number on the strip", aliases: ["batch", "batch no", "batch number", "batch #"] },
  { key: "expiry", head: "Expiry", group: "stock", what: "MM/YY, e.g. 04/29 (04/2029 also works)", aliases: ["expiry", "exp", "exp date", "expiry date", "expiry mm/yy", "exp mm/yy"] },
  { key: "strips", head: "Stock (strips)", group: "stock", what: "Full strips / packs in hand (bottles for a syrup)", aliases: ["stock (strips)", "strips", "packs", "stock strips", "qty strips", "qty (strips)", "stock (packs)", "qty (packs)", "stock packs", "no of strips"] },
  { key: "mrp", head: "MRP", group: "stock", what: "₹ per strip / pack (as printed)", aliases: ["mrp", "mrp per pack", "mrp/pack", "mrp per strip", "mrp/strip", "m r p"] },
  { key: "generic", head: "Salt", group: "recommended", what: "e.g. Pregabalin", aliases: ["salt", "generic", "composition", "content", "generic name", "molecule"] },
  { key: "strength", head: "Strength", group: "recommended", what: "e.g. 75 mg", aliases: ["strength", "potency"] },
  { key: "form", head: "Form", group: "recommended", what: "tablet / capsule / syrup / injection / cream / drops / powder / other", aliases: ["form", "type", "dosage form"] },
  { key: "packSize", head: "Pack", group: "recommended", what: "Tablets per strip (1 for a bottle)", aliases: ["pack", "pack size", "packing", "units per pack", "conversion", "unit per strip", "units per strip", "tabs per strip", "tablets per strip"] },
  { key: "boxStrips", head: "Box", group: "recommended", what: "Strips per box (default 10)", aliases: ["box", "strips per box", "box qty", "box strips", "per box", "strips/box", "packs per box", "box packing"] },
  { key: "gstRate", head: "GST %", group: "recommended", what: "0 / 5 / 12 / 18", aliases: ["gst %", "gst", "gst%", "gst rate", "tax", "tax%", "tax %", "gst (%)"] },
  { key: "hsn", head: "HSN", group: "recommended", what: "e.g. 30049099", aliases: ["hsn", "hsn code", "hsn/sac"] },
  { key: "manufacturer", head: "Company", group: "recommended", what: "Maker, e.g. Intas", aliases: ["company", "manufacturer", "mfr", "mfg", "company name", "mfg by", "marketed by"] },
  { key: "costPack", head: "Purchase rate", group: "recommended", what: "₹ per strip, before GST", aliases: ["purchase rate", "rate", "cost", "ptr", "purchase price", "p rate"] },
  { key: "schedule", head: "Schedule", group: "recommended", what: "H / H1 / X or blank", aliases: ["schedule", "sch"] },
  { key: "rack", head: "Rack", group: "recommended", what: "Shelf / rack, e.g. A3", aliases: ["rack", "rack no", "shelf", "location"] },
  { key: "reorder", head: "Reorder (strips)", group: "recommended", what: "Order again when stock falls to this many strips", aliases: ["reorder (strips)", "reorder", "reorder strips", "reorder level", "min", "min qty"] },
  { key: "loose", head: "Loose", group: "recommended", what: "Extra tablets besides the full strips", aliases: ["loose", "loose tabs", "loose tablets", "extra tablets", "loose qty"] },
  { key: "barcode", head: "Barcode", group: "recommended", what: "Company barcode, if the strip has one", aliases: ["barcode", "bar code", "barcode no", "ean", "ean code", "gtin"] },
];
/** Old stock columns without a unit ("Qty"): the preview asks once if they are strips or tablets. */
const QTY_ALIASES = ["qty", "quantity", "stock", "closing", "closing stock", "stock qty", "balance", "bal qty"];
/** Stock columns that say tablets. */
const UNITS_ALIASES = ["stock (tablets)", "qty (tablets)", "stock (units)", "qty (units)", "tablets", "units", "qty units", "stock tablets", "stock in units"];

const GROUP_TEXT = { required: "Required", stock: "For stock (needed to add stock)", recommended: "Recommended" } as const;

const normHead = (h: string) => h.toLowerCase().replace(/[.:*_]/g, " ").replace(/\s+/g, " ").trim();
const withoutBrackets = (h: string) => h.replace(/\(.*?\)|\[.*?\]|₹/g, " ").replace(/\s+/g, " ").trim();

// ─── Reading a file ───────────────────────────────────────────────────────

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
      rows.push(cur);
      cur = [];
      cell = "";
    } else cell += ch;
  }
  cur.push(cell);
  rows.push(cur);
  return rows;
}

/** Marks a cell that Excel stored as a date (see toExpiry). */
const DATE_CELL = "\u0001date:";

/** An .xlsx sheet as text cells (the reader is loaded only when a file is chosen). */
async function readXlsx(file: File): Promise<string[][]> {
  const { readSheet } = await import("read-excel-file/universal-single-thread");
  const data = await readSheet(await file.arrayBuffer());
  return data.map((row) =>
    row.map((v) => {
      if (v == null) return "";
      if (v instanceof Date) return `${DATE_CELL}${v.toISOString().slice(0, 10)}`;
      if (typeof v === "number") return Number.isInteger(v) ? v.toFixed(0) : String(v);
      return String(v);
    }),
  );
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const ym = (y: number, m: number) => (m >= 1 && m <= 12 && y >= 2000 && y <= 2099 ? `${y}-${String(m).padStart(2, "0")}` : null);
const year = (s: string) => (s.length === 2 ? 2000 + Number(s) : Number(s));

/**
 * Expiry → YYYY-MM. Takes MM/YY, MM/YYYY, M-YY, DD/MM/YY(YY), YYYY-MM(-DD),
 * "Apr 2029", "Apr-29", "30 Apr 2029", and Excel date cells. A date cell in the
 * current year that is not the 1st or the last of the month is refused: that is
 * Excel turning a typed "04/29" into 29 April of this year.
 */
export function toExpiry(raw: string): { ok: string } | { bad: string } {
  const s = raw.trim().toLowerCase();
  if (s.startsWith(DATE_CELL)) {
    const d = s.slice(DATE_CELL.length);
    const [y, m, day] = [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))];
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    if (y === Number(istNow().date.slice(0, 4)) && day !== 1 && day !== last) return { bad: `Excel changed the expiry into the date ${d.slice(8, 10)}/${d.slice(5, 7)}/${y}. Type it as 04/2029 (month/year)` };
    const v = ym(y, m);
    return v ? { ok: v } : { bad: "expiry is not a month" };
  }
  let mt = /^(\d{1,2})\s*[/\-.]\s*(\d{2}|\d{4})$/.exec(s);
  let v: string | null = null;
  if (mt) v = ym(year(mt[2]!), Number(mt[1]));
  else if ((mt = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})$/.exec(s))) v = ym(year(mt[3]!), Number(mt[2]));
  else if ((mt = /^(\d{4})[/\-.](\d{1,2})(?:[/\-.]\d{1,2})?$/.exec(s))) v = ym(Number(mt[1]), Number(mt[2]));
  else if ((mt = /^(?:\d{1,2}[\s\-/]+)?([a-z]{3,9})[\s\-/.,']*(\d{2}|\d{4})$/.exec(s))) {
    const m = MONTHS.indexOf(mt[1]!.slice(0, 3));
    if (m >= 0) v = ym(year(mt[2]!), m + 1);
  } else if (/^\d{5}$/.test(s) && Number(s) > 36000 && Number(s) < 80000) {
    // An Excel date serial number that lost its date format.
    const d = new Date((Number(s) - 25569) * 86400_000).toISOString();
    v = ym(Number(d.slice(0, 4)), Number(d.slice(5, 7)));
  }
  return v ? { ok: v } : { bad: `expiry "${raw.trim()}" not understood: write MM/YY, e.g. 04/29` };
}

/** One row ready for POST /pharmacy/import. */
export type ImportRow = {
  line: number;
  name: string;
  strength: string;
  generic?: string;
  form?: string;
  unit?: string;
  packSize?: number;
  boxStrips?: number;
  gstRate?: number;
  hsn?: string;
  mrp?: number;
  manufacturer?: string;
  costPack?: number;
  schedule?: string;
  rack?: string;
  reorderStrips?: number;
  batch?: string;
  expiry?: string;
  strips?: number;
  loose?: number;
  /** Stock from a column without a unit, or one in tablets (see `qtyCol`). */
  qty?: number;
  barcode?: string;
};
export type Parsed = {
  rows: ImportRow[];
  /** Rows left out or values ignored, with the spreadsheet row number. */
  problems: string[];
  skippedRows: number;
  /** Where the stock number came from: strips (the template), tablets, or a "Qty" column to ask about. */
  qtyCol: "strips" | "units" | "ask" | null;
  headers: string[];
};

const num = (v?: string) => {
  if (v == null) return undefined;
  const t = v.replace(/[,₹\s%]/g, "").replace(/^rs\.?/i, "");
  return t !== "" && !Number.isNaN(Number(t)) ? Number(t) : undefined;
};

/** Rows of a stock list → import rows. The header row is found in the first 15 rows (exports start with title lines). */
export function rowsFromTable(table: string[][]): Parsed | null {
  let headAt = -1;
  const idx: Partial<Record<ColKey | "qty" | "units", number>> = {};
  const all = [...STOCK_COLUMNS.map((c) => [c.key, c.aliases] as const), ["qty", QTY_ALIASES] as const, ["units", UNITS_ALIASES] as const];
  for (let r = 0; r < Math.min(15, table.length) && headAt < 0; r++) {
    const head = (table[r] ?? []).map((h) => normHead(String(h ?? "")));
    const found: typeof idx = {};
    head.forEach((h, i) => {
      if (!h) return;
      // The whole header first ("stock (strips)"), then without brackets ("mrp (₹)" → "mrp").
      const k = all.find(([, names]) => names.includes(h))?.[0] ?? all.find(([, names]) => names.includes(withoutBrackets(h)))?.[0];
      if (k && found[k] == null) found[k] = i;
    });
    if (found.name != null) (headAt = r), Object.assign(idx, found);
  }
  if (headAt < 0) return null;
  const qtyCol: Parsed["qtyCol"] = idx.strips != null ? "strips" : idx.units != null ? "units" : idx.qty != null ? "ask" : null;
  const problems: string[] = [];
  const rows: ImportRow[] = [];
  let skippedRows = 0;
  const merged = new Map<string, ImportRow>();
  table.slice(headAt + 1).forEach((cells, n) => {
    const line = headAt + n + 2; // spreadsheet row number (1-based, after the header)
    const g = (k: keyof typeof idx) => (idx[k] != null ? String(cells[idx[k]!] ?? "").trim() : "");
    if (!cells.some((c) => String(c ?? "").trim())) return;
    const name = g("name").slice(0, 120);
    const skip = (why: string) => (problems.push(`Row ${line}: ${why}, row skipped`), skippedRows++);
    if (/^(total|grand total|sub total)\b/i.test(name)) return;
    if (name.length < 2) return void skip("no medicine name");
    const r: ImportRow = { line, name, strength: g("strength").slice(0, 40) };
    const generic = g("generic");
    if (generic) r.generic = generic.slice(0, 160);
    // Form from the column, else from the name ("… Cap", "… Syp"); plain names stay as they are.
    const formText = g("form").toLowerCase();
    const hint = formText || name.toLowerCase();
    const form =
      (formText && FORMS.find((x) => formText.startsWith(x.slice(0, 3)))) ||
      (/\bcap/.test(hint) ? "capsule" : /\b(syr|syp|syrup)\b/.test(hint) ? "syrup" : /\bsusp/.test(hint) ? "suspension" : /\binj/.test(hint) ? "injection" : /\b(drop|drops)\b/.test(hint) ? "drops" : /\bgel\b/.test(hint) ? "gel" : /\boint/.test(hint) ? "ointment" : /\bcream\b/.test(hint) ? "cream" : /\b(tab|tabs|tablet)\b/.test(hint) ? "tablet" : "");
    if (form) (r.form = form), (r.unit = UNIT_FOR[form] ?? "tab");
    // "10", "10's", "1x10", "1*15" → the last number; "100 ml" bottles are one unit each.
    const packText = g("packSize");
    if (packText) {
      const p = /\d\s*(ml|gm|g|mg|kg|l)\b/i.test(packText) ? 1 : Number(/(\d+)\D*$/.exec(packText)?.[1] ?? NaN);
      if (p >= 1 && p <= 1000) r.packSize = Math.round(p);
      else problems.push(`Row ${line}: Pack "${packText}" not understood, ignored`);
    }
    const box = num(/(\d+)/.exec(g("boxStrips"))?.[1]);
    if (box && box >= 1) r.boxStrips = Math.min(1000, Math.round(box));
    const gstText = g("gstRate");
    const gst = num(gstText);
    if (gstText) {
      if ([0, 5, 12, 18, 28].includes(gst ?? -1)) r.gstRate = gst;
      else problems.push(`Row ${line}: GST "${gstText}" is not 0/5/12/18, ignored`);
    }
    const hsn = g("hsn").replace(/\D/g, "");
    if (hsn) {
      if (/^\d{4,8}$/.test(hsn)) r.hsn = hsn;
      else problems.push(`Row ${line}: HSN "${g("hsn")}" is not 4–8 digits, ignored`);
    }
    const mrp = num(g("mrp"));
    if (mrp != null && mrp > 0) r.mrp = mrp;
    const company = g("manufacturer");
    if (company) r.manufacturer = company.slice(0, 80);
    const cost = num(g("costPack"));
    if (cost != null && cost >= 0) r.costPack = cost;
    const sch = g("schedule").toUpperCase().replace(/^SCH(EDULE)?\.?\s*/, "").trim();
    if (sch) {
      if (["H", "H1", "X", "G"].includes(sch)) r.schedule = sch;
      else problems.push(`Row ${line}: Schedule "${g("schedule")}" is not H / H1 / X, ignored`);
    }
    const rack = g("rack");
    if (rack) r.rack = rack.slice(0, 20);
    const reorder = num(g("reorder"));
    if (reorder != null && reorder >= 0) r.reorderStrips = Math.round(reorder);
    const batch = g("batch");
    if (batch) r.batch = batch.slice(0, 30);
    const expText = g("expiry");
    if (expText) {
      const e = toExpiry(expText);
      if ("bad" in e) return void skip(`${name}: ${e.bad}`);
      r.expiry = e.ok;
    }
    // Stock: whole strips (+ loose tablets), or a number to be read as strips or tablets.
    const stockText = qtyCol === "strips" ? g("strips") : qtyCol === "units" ? g("units") : qtyCol === "ask" ? g("qty") : "";
    if (stockText) {
      const q = num(stockText);
      if (q == null || q < 0 || !Number.isInteger(q)) return void skip(`${name}: stock "${stockText}" must be a whole number${qtyCol === "strips" ? " of strips (extra tablets go in Loose)" : ""}`);
      if (qtyCol === "strips") r.strips = q;
      else r.qty = q;
    }
    const looseText = g("loose");
    if (looseText) {
      const l = num(looseText);
      if (l == null || l < 0 || !Number.isInteger(l)) return void skip(`${name}: Loose "${looseText}" must be a whole number of tablets`);
      if (l > 0) r.loose = l;
    }
    // Excel shows long numbers as 8.90103E+12 in a CSV: only take a code that is still whole.
    const code = g("barcode");
    if (code && !/e\+/i.test(code)) r.barcode = code.slice(0, 300);
    else if (code) problems.push(`Row ${line}: barcode "${code}" was cut short by Excel, ignored`);
    // The same medicine (and batch) twice: added together into the first row.
    const key = [name, r.strength, r.batch ?? "", r.expiry ?? "", r.mrp ?? ""].join("|").toLowerCase();
    const first = merged.get(key);
    if (first) {
      const hasStock = r.strips || r.loose || r.qty;
      if (hasStock) {
        if (r.strips != null) first.strips = (first.strips ?? 0) + r.strips;
        if (r.loose != null) first.loose = (first.loose ?? 0) + r.loose;
        if (r.qty != null) first.qty = (first.qty ?? 0) + r.qty;
      }
      for (const [k, v] of Object.entries(r)) if (v != null && (first as Record<string, unknown>)[k] == null) (first as Record<string, unknown>)[k] = v;
      problems.push(`Row ${line}: same as row ${first.line}${r.batch ? ` (batch ${r.batch})` : ""}${hasStock ? ", stock added together" : ", merged"}`);
      return;
    }
    merged.set(key, r);
    rows.push(r);
  });
  return { rows, problems, skippedRows, qtyCol, headers: (table[headAt] ?? []).map(String) };
}

// ─── Writing Excel files ──────────────────────────────────────────────────

type Cell = string | number | null;
type ExportRow = {
  name: string;
  batch: string;
  expiry: string;
  strips: number | null;
  loose: number | null;
  mrp: number | null;
  salt: string;
  strength: string;
  form: string;
  pack: number;
  box: number;
  gstRate: number;
  hsn: string;
  company: string;
  rate: number | null;
  schedule: string;
  rack: string;
  reorderStrips: number;
  barcode: string;
};
const mmyy = (e: string) => (e ? `${e.slice(5, 7)}/${e.slice(2, 4)}` : "");
/** Columns kept as text, so Excel doesn't turn 04/29 into a date or a barcode into 8.9E+12. */
const TEXT_COLS = new Set<ColKey>(["batch", "expiry", "hsn", "barcode", "strength"]);

const exportCells = (r: ExportRow): Cell[] => [r.name, r.batch, mmyy(r.expiry), r.strips, r.mrp, r.salt, r.strength, r.form, r.pack, r.box, r.gstRate, r.hsn, r.company, r.rate, r.schedule, r.rack, r.reorderStrips || null, r.loose || null, r.barcode];

const HOW_TO = (): Cell[][] => [
  ["How to fill the stock sheet · स्टॉक शीट कैसे भरें"],
  [],
  ["Column", "Needed?", "What to write"],
  ...STOCK_COLUMNS.map((c) => [c.head, GROUP_TEXT[c.group], c.what]),
  [],
  ["One row per batch. A medicine with two batches has two rows. A medicine without stock: fill Name and leave Batch / Stock empty."],
  ["Stock is in STRIPS (packs, bottles). 10 strips of 10 tablets + Loose 4 = 104 tablets."],
  ["Expiry: type 04/2029, or start with an apostrophe ('04/29) so Excel keeps it as you typed."],
  ["Expired batches and batches expiring this month are not added (they are listed as warnings)."],
  ["Column names are not case-sensitive, the order doesn't matter, extra columns are ignored."],
];

async function writeXlsx(fileName: string, rows: Cell[][]) {
  const { default: writeXlsxFile } = await import("write-excel-file/browser");
  const bold = { fontWeight: "bold" as const, backgroundColor: "#efe9df" };
  const data = [
    STOCK_COLUMNS.map((c) => ({ value: c.head, ...bold })),
    ...rows.map((r) =>
      r.map((v, i) => {
        if (v == null || v === "") return null;
        const text = TEXT_COLS.has(STOCK_COLUMNS[i]!.key);
        return typeof v === "number" && !text ? { value: v, type: Number } : { value: String(v), type: String, ...(text ? { format: "@" } : {}) };
      }),
    ),
  ];
  const how = HOW_TO().map((r, i) => r.map((v) => (v == null ? null : { value: String(v), ...(i === 0 || i === 2 ? { fontWeight: "bold" as const } : {}) })));
  await writeXlsxFile([
    { sheet: "Stock", data, columns: STOCK_COLUMNS.map((c) => ({ width: c.key === "name" ? 28 : c.key === "generic" || c.key === "manufacturer" ? 20 : Math.max(9, c.head.length + 2) })), stickyRowsCount: 1 },
    { sheet: "How to fill", data: how, columns: [{ width: 18 }, { width: 30 }, { width: 70 }] },
  ]).toFile(fileName);
}

/** The whole stock (every active medicine, one row per batch in stock): the backup and the template in one. */
export async function downloadStock() {
  const r = await get<{ date: string; rows: ExportRow[]; medicines: number; batches: number }>("/pharmacy/stock/export");
  await writeXlsx(`dsp-stock-${r.date}.xlsx`, r.rows.map(exportCells));
  return r;
}

/** An empty sheet with three example rows: a tablet strip, a capsule and a syrup. */
export async function downloadTemplate() {
  const y = String(Number(istNow().date.slice(2, 4)) + 3);
  await writeXlsx("dsp-stock-template.xlsx", [
    ["Dolo 650", "DL4521", `04/${y}`, 12, 33.6, "Paracetamol", "650 mg", "tablet", 15, 10, 12, "30049099", "Micro Labs", 22.5, "", "A1", 5, 4, ""],
    ["Pregabid 75", "PG2201", `09/${y}`, 6, 150, "Pregabalin", "75 mg", "capsule", 10, 10, 12, "30049099", "Intas", 95, "H", "B2", 2, null, ""],
    ["Grilinctus Syrup", "GS0912", `06/${y}`, 8, 118.5, "Dextromethorphan + Chlorpheniramine", "100 ml", "syrup", 1, 6, 12, "30049011", "Franco-Indian", 70, "", "C1", 3, null, ""],
  ]);
}

// ─── The sheet: three choices ─────────────────────────────────────────────

type View = "menu" | "import" | "clear";

export function StockExcelSheet({ onClose, onPrint, initial = "menu" }: { onClose: () => void; onPrint: (itemIds: string[]) => void; initial?: View }) {
  const admin = useAuth().user?.role === "admin";
  const [view, setView] = useState<View>(initial);
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);
  const download = async () => {
    setDownloading(true);
    try {
      const r = await downloadStock();
      toast(`Downloaded: ${r.medicines} medicines, ${r.batches} batches`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setDownloading(false);
    }
  };
  if (view === "import") return <ImportFlow onClose={onClose} onBack={() => setView("menu")} onPrint={onPrint} onDownload={download} downloading={downloading} />;
  if (view === "clear" && admin) return <ClearFlow onClose={onClose} onBack={() => setView("menu")} onDownload={download} downloading={downloading} />;
  return (
    <Sheet open onClose={onClose} title="Stock in Excel">
      <div className="space-y-3">
        <Choice icon={<DownloadSimple size={28} />} title="Download stock as Excel" hi="स्टॉक एक्सेल में डाउनलोड करें" onClick={download} busy={downloading}>
          Every medicine with its batches, in the same columns as the import. Keep it as a backup, or fill it and import it back.
        </Choice>
        <Choice icon={<FileArrowUp size={28} />} title="Import from Excel" hi="एक्सेल से स्टॉक डालें" onClick={() => setView("import")} tone="ember">
          {admin ? "Add medicines and stock from an Excel or CSV file, or replace all stock with the file." : "Add medicines to the list from an Excel or CSV file. Only the admin can import stock."}
        </Choice>
        {admin && (
          <Choice icon={<Trash size={28} />} title="Clear stock" hi="स्टॉक साफ़ करें" onClick={() => setView("clear")} tone="danger">
            Make all stock zero, or delete all medicines to start again. Admin only.
          </Choice>
        )}
      </div>
    </Sheet>
  );
}

function Choice({ icon, title, hi, children, onClick, busy, tone }: { icon: ReactNode; title: string; hi: string; children: ReactNode; onClick: () => void; busy?: boolean; tone?: "ember" | "danger" }) {
  const ring = tone === "danger" ? "hover:ring-ember-deep" : "hover:ring-ember";
  const chip = tone === "danger" ? "bg-ember-soft text-ember-deep" : tone === "ember" ? "bg-ember text-white" : "bg-sky-soft text-sky";
  return (
    <button type="button" disabled={busy} onClick={onClick} className={`card flex w-full items-start gap-4 p-4 text-left ring-0 hover:ring-2 ${ring} disabled:opacity-60`}>
      <span className={`grid size-14 shrink-0 place-items-center rounded-2xl ${chip}`}>{icon}</span>
      <span className="min-w-0">
        <span className="display block text-xl">{busy ? "Preparing the file…" : title}</span>
        <span lang="hi" className="block text-sm text-muted">
          {hi}
        </span>
        <span className="mt-1 block text-sm text-ink-2">{children}</span>
      </span>
    </button>
  );
}

/** The column list, as a short table. */
export function ColumnTable() {
  return (
    <div className="overflow-hidden rounded-2xl ring-1 ring-rule">
      <table className="w-full text-left text-xs">
        <tbody className="divide-y divide-rule">
          {(["required", "stock", "recommended"] as const).map((g) => (
            <ColumnGroup key={g} group={g} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
function ColumnGroup({ group }: { group: Col["group"] }) {
  const cols = STOCK_COLUMNS.filter((c) => c.group === group);
  const tone = group === "required" ? "bg-ember-soft text-ember-deep" : group === "stock" ? "bg-sky-soft text-sky" : "bg-paper-2 text-muted";
  return (
    <>
      <tr className={tone}>
        <th colSpan={2} className="px-3 py-1.5 font-semibold">
          {GROUP_TEXT[group]}
          {group === "required" && <Hi>ज़रूरी</Hi>}
          {group === "stock" && <Hi>स्टॉक के लिए</Hi>}
          {group === "recommended" && <Hi>हो सके तो भरें</Hi>}
        </th>
      </tr>
      {cols.map((c) => (
        <tr key={c.key}>
          <td className="w-36 px-3 py-1.5 font-semibold whitespace-nowrap">{c.head}</td>
          <td className="px-3 py-1.5 text-ink-2">{c.what}</td>
        </tr>
      ))}
    </>
  );
}

function Back({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-ink" onClick={onBack}>
      <ArrowLeft size={14} /> Back
    </button>
  );
}

// ─── Import ───────────────────────────────────────────────────────────────

type DryRow = { line: number | null; itemId: string; status: "new" | "update"; pack: number; units: number; stock: boolean };
type ImportReply = {
  created: number;
  updated: number;
  stocked: number;
  units: number;
  strips: number;
  value: number;
  skipped: number;
  zeroed: { batches: number; units: number; strips: number; value: number } | null;
  warnings: string[];
  itemIds: string[];
  createdIds: string[];
  linked: number;
  qrReady: number;
  rows?: DryRow[];
};
type Totals = { newMeds: number; updatedMeds: number; batches: number; units: number; strips: number; value: number; zeroed: ImportReply["zeroed"]; warnings: string[]; itemIds: string[]; linked: number; rows: DryRow[] };
const CHUNK = 100;

function ImportFlow({ onClose, onBack, onPrint, onDownload, downloading }: { onClose: () => void; onBack: () => void; onPrint: (itemIds: string[]) => void; onDownload: () => void; downloading: boolean }) {
  const toast = useToast();
  const dialog = useDialog();
  const admin = useAuth().user?.role === "admin";
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [fileName, setFileName] = useState("");
  const [reading, setReading] = useState(false);
  const [mode, setMode] = useState<"add" | "replace">("add");
  const [qtyAs, setQtyAs] = useState<"strip" | "unit">("strip");
  const [preview, setPreview] = useState<Totals | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<Totals | null>(null);

  /** Rows as sent: a "Qty" column becomes strips or tablets as chosen. */
  const send = (p: Parsed) =>
    p.rows.map((r) => {
      if (r.qty == null) return r;
      const { qty, ...rest } = r;
      return p.qtyCol === "ask" && qtyAs === "strip" ? { ...rest, strips: qty } : { ...rest, qty: qty + (r.loose ?? 0), loose: undefined };
    });

  async function runAll(p: Parsed, dryRun: boolean, m = mode): Promise<Totals> {
    const rows = send(p);
    const t: Totals = { newMeds: 0, updatedMeds: 0, batches: 0, units: 0, strips: 0, value: 0, zeroed: null, warnings: [], itemIds: [], linked: 0, rows: [] };
    const newNames = new Set<string>();
    const updated = new Set<string>();
    for (let i = 0; i < rows.length; i += CHUNK) {
      if (!dryRun) setBusy(`${Math.min(i + CHUNK, rows.length)} / ${rows.length}`);
      const part = rows.slice(i, i + CHUNK);
      let r: ImportReply;
      try {
        r = await post<ImportReply>("/pharmacy/import", { rows: part, mode: m, continues: i > 0, dryRun });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new Error(i > 0 && !dryRun ? `Saved up to row ${rows[i - 1]!.line}. Then: ${msg}` : msg);
      }
      if (i === 0) t.zeroed = r.zeroed;
      t.batches += r.stocked;
      t.units += r.units;
      t.strips += r.strips;
      t.value += r.value;
      t.linked += r.linked ?? 0;
      t.warnings.push(...r.warnings);
      for (const id of r.itemIds) if (!t.itemIds.includes(id)) t.itemIds.push(id);
      for (const row of r.rows ?? []) t.rows.push(row);
      // Medicines counted once even when their batches come in different parts of the file.
      if (dryRun) {
        (r.rows ?? []).forEach((row, j) => (row.status === "new" ? newNames.add(`${part[j]!.name}|${part[j]!.strength}`.toLowerCase()) : updated.add(row.itemId)));
      } else {
        for (const id of r.createdIds) newNames.add(id);
        for (const id of r.itemIds) if (!r.createdIds.includes(id)) updated.add(id);
      }
    }
    t.newMeds = newNames.size;
    // A medicine made in an earlier part counts as new, not as updated.
    t.updatedMeds = dryRun ? updated.size : [...updated].filter((id) => !newNames.has(id)).length;
    t.value = Math.round(t.value * 100) / 100;
    t.strips = Math.round(t.strips);
    return t;
  }

  const check = async (p: Parsed, m = mode) => {
    setChecking(true);
    setPreview(null);
    try {
      setPreview(await runAll(p, true, m));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setChecking(false);
    }
  };

  const onFile = async (file: File) => {
    setResult(null);
    setParsed(null);
    setPreview(null);
    const ext = file.name.toLowerCase().split(".").pop();
    if (ext === "xls") return toast("This is an old Excel file (.xls). In Excel use File → Save as → Excel Workbook (.xlsx) or CSV, then choose that file.", "error");
    if (ext !== "xlsx" && ext !== "csv" && ext !== "txt") return toast("Choose an Excel (.xlsx) or CSV file", "error");
    setReading(true);
    try {
      const table = ext === "xlsx" ? await readXlsx(file) : parseCsv((await file.text()).replace(/^\ufeff/, ""));
      const out = rowsFromTable(table);
      if (!out) return toast("Could not find a Name column in the first 15 rows", "error");
      if (!out.rows.length) return toast("No medicine names found under the header row", "error");
      setFileName(file.name);
      setParsed(out);
      void check(out);
    } catch (e) {
      toast(`Could not read this file: ${e instanceof Error ? e.message : String(e)}`, "error");
    } finally {
      setReading(false);
    }
  };

  const run = async () => {
    if (!parsed || !preview) return;
    if (mode === "replace") {
      const ok = await dialog.confirm({
        title: "Replace all stock?",
        body: (
          <p>
            All current stock{preview.zeroed ? ` (${preview.zeroed.batches} batches, ${rupee(preview.zeroed.value)} at MRP)` : ""} becomes <b>0</b> first, then the stock in this file is added. Medicines not in the file stay in the list with stock 0.
          </p>
        ),
        confirm: "Replace stock",
        danger: true,
      });
      if (!ok) return;
    }
    try {
      setResult(await runAll(parsed, false));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy("");
    }
  };

  if (result)
    return (
      <Sheet open onClose={onClose} title="Import done">
        <div className="space-y-4 text-sm">
          <div className="rounded-3xl bg-sage-soft p-5 text-center">
            <CheckCircle size={40} weight="fill" className="mx-auto text-sage" />
            <p className="display mt-2 text-3xl">
              <span className="num">{result.itemIds.length}</span> medicines imported
            </p>
            <p className="mt-1 text-base font-semibold text-sage">
              QR codes ready<Hi>क्यूआर कोड तैयार</Hi>
            </p>
            <p className="num mt-2 text-muted">
              {result.newMeds} new · {result.updatedMeds} updated
              {result.batches ? ` · ${result.batches} batches, ${result.strips.toLocaleString("en-IN")} strips, ${rupee(result.value)} at MRP` : " · no stock added"}
              {result.zeroed ? ` · old stock set to 0 first (${result.zeroed.batches} batches)` : ""}
              {result.linked ? ` · ${result.linked} company barcodes linked` : ""}
            </p>
          </div>
          <button type="button" className="btn btn-ember h-14 w-full text-base" onClick={() => onPrint(result.itemIds)} disabled={!result.itemIds.length}>
            <QrCode size={22} /> Print QR labels<Hi>लेबल प्रिंट करें</Hi>
          </button>
          <p className="text-center text-xs text-muted">Each medicine has a STRIP label and a BOX label. Next you choose how many of each.</p>
          <Problems list={result.warnings} title="Notes from the import" />
          <button type="button" className="btn btn-ghost w-full" onClick={onClose}>
            Done
          </button>
        </div>
      </Sheet>
    );

  // In row order, whether the browser or the server found them.
  const rowNo = (t: string) => Number(/^Row (\d+)/.exec(t)?.[1] ?? 0);
  const allProblems = [...(parsed?.problems ?? []), ...(preview?.warnings ?? [])].sort((a, b) => rowNo(a) - rowNo(b));
  const stockRows = parsed && preview ? parsed.rows.map((r, i) => ({ r, d: preview.rows[i] })).filter((x) => x.d?.stock) : [];
  const ex = stockRows[0];
  return (
    <Sheet open onClose={onClose} title="Import from Excel" wide>
      <div className="space-y-4 text-sm">
        <Back onBack={onBack} />
        {!parsed && (
          <>
            <p className="text-ink-2">
              One row per batch. Stock is counted in <b>strips</b> (packs, bottles), not tablets.
              <span lang="hi" className="block text-muted">
                हर बैच की एक लाइन। स्टॉक पत्तों (स्ट्रिप) में लिखें, गोलियों में नहीं।
              </span>
            </p>
            <ColumnTable />
            <p className="text-xs text-muted">Column names are not case-sensitive and can be in any order; extra columns are ignored. Expired batches and batches expiring this month are not added.</p>
            {!admin && <p className="rounded-2xl bg-amber-soft p-3 text-amber">You can add medicines to the list. Stock in the file is added only when the admin imports it.</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => void downloadTemplate().catch((e) => toast(String(e), "error"))}>
                <FileXls size={18} /> Download template
              </button>
              <button type="button" className="btn btn-ghost" disabled={downloading} onClick={onDownload}>
                <DownloadSimple size={18} /> {downloading ? "Preparing…" : "Download current stock"}
              </button>
            </div>
          </>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <label className={`btn ${parsed ? "btn-ghost" : "btn-primary h-12"} cursor-pointer`}>
            <FileArrowUp size={18} /> {reading ? "Reading…" : parsed ? "Choose another file" : "Choose Excel / CSV file"}
            <input type="file" className="sr-only" accept=".xlsx,.csv,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => (e.target.files?.[0] && onFile(e.target.files[0]), (e.target.value = ""))} />
          </label>
          {fileName && <span className="text-xs text-muted">{fileName}</span>}
        </div>

        {parsed && (
          <>
            {parsed.qtyCol === "ask" && (
              <div className="rounded-2xl bg-sky-soft p-3">
                <p className="font-semibold text-sky">
                  Is the "{parsed.headers.find((h) => QTY_ALIASES.includes(normHead(h))) ?? "Qty"}" column in strips or in tablets?<Hi>पत्ते या गोलियाँ?</Hi>
                </p>
                <div className="mt-2 flex gap-2">
                  {(["strip", "unit"] as const).map((u) => (
                    <button key={u} type="button" className={`btn btn-sm ${qtyAs === u ? "btn-primary" : "btn-ghost"}`} onClick={() => (setQtyAs(u), setPreview(null))}>
                      {u === "strip" ? "Strips / packs" : "Tablets / units"}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {admin && (
              <div className="grid gap-2 sm:grid-cols-2">
                {(["add", "replace"] as const).map((m) => (
                  <button key={m} type="button" onClick={() => (setMode(m), void check(parsed, m))} className={`rounded-2xl p-3 text-left ring-2 ${mode === m ? (m === "replace" ? "bg-ember-soft ring-ember" : "bg-sage-soft ring-sage") : "bg-card ring-rule"}`}>
                    <span className="block font-semibold">{m === "add" ? "Add to current stock" : "Replace all stock with this file"}</span>
                    <span lang="hi" className="block text-xs text-muted">
                      {m === "add" ? "मौजूदा स्टॉक में जोड़ें" : "पूरा स्टॉक इस फ़ाइल से बदलें"}
                    </span>
                    <span className="mt-1 block text-xs text-ink-2">{m === "add" ? "The same batch already in stock gets the file's strips added." : "All stock becomes 0 first, then the file's stock. Medicines not in the file stay with 0."}</span>
                  </button>
                ))}
              </div>
            )}
            {!preview ? (
              checking ? (
                <Skeleton className="h-28" />
              ) : (
                <button type="button" className="btn btn-primary w-full" onClick={() => void check(parsed)}>
                  Check the file
                </button>
              )
            ) : (
              <>
                <dl className="num grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    ["New medicines", String(preview.newMeds)],
                    ["Already in list (updated)", String(preview.updatedMeds)],
                    ["Batches with stock", String(preview.batches)],
                    ["Strips · value at MRP", `${preview.strips.toLocaleString("en-IN")} · ${rupee(preview.value)}`],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-paper-2 px-3 py-2">
                      <dt className="text-xs text-muted">{k}</dt>
                      <dd className="font-semibold">{v}</dd>
                    </div>
                  ))}
                </dl>
                {mode === "replace" && preview.zeroed && (
                  <p className="rounded-2xl bg-ember-soft p-3 text-ember-deep">
                    <Warning size={16} weight="fill" className="mr-1 inline" />
                    Current stock ({preview.zeroed.batches} batches, {preview.zeroed.strips.toLocaleString("en-IN")} strips, {rupee(preview.zeroed.value)} at MRP) becomes 0 first.
                  </p>
                )}
                {ex && (
                  <p className="text-ink-2">
                    Stock is saved in tablets: <b className="num">{ex.r.strips ?? ex.r.qty ?? 0} {qtyLabel(parsed, qtyAs)}</b>
                    {ex.r.loose ? <b className="num"> + {ex.r.loose} loose</b> : null} of {ex.r.name} (pack {ex.d!.pack}) = <b className="num">{ex.d!.units} tablets</b>.
                  </p>
                )}
                {stockRows.length > 0 && (
                  <div className="max-h-56 overflow-auto rounded-xl ring-1 ring-rule">
                    <table className="num w-full text-left text-xs">
                      <thead className="sticky top-0 bg-paper-2 text-muted">
                        <tr>
                          {["Row", "Medicine", "Batch", "Exp", "Strips", "Loose", "= Tablets", "MRP", ""].map((h) => (
                            <th key={h} className="px-2 py-1.5 font-semibold">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-rule">
                        {stockRows.slice(0, 30).map(({ r, d }) => (
                          <tr key={r.line}>
                            <td className="px-2 py-1 text-faint">{r.line}</td>
                            <td className="px-2 py-1 font-semibold">
                              {r.name} <span className="font-normal text-muted">{r.strength}</span>
                            </td>
                            <td className="px-2 py-1">{r.batch}</td>
                            <td className="px-2 py-1">{r.expiry ? mmyy(r.expiry) : ""}</td>
                            <td className="px-2 py-1">{r.strips ?? (qtyAs === "strip" && parsed.qtyCol === "ask" ? r.qty : "")}</td>
                            <td className="px-2 py-1">{r.loose ?? ""}</td>
                            <td className="px-2 py-1 font-semibold">{d!.units}</td>
                            <td className="px-2 py-1">{r.mrp != null ? rupee(r.mrp) : "list"}</td>
                            <td className="px-2 py-1">{d!.status === "new" ? <span className="chip bg-sky-soft text-sky">new</span> : null}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {stockRows.length > 30 && <p className="px-2 py-1 text-xs text-faint">and {stockRows.length - 30} more batches</p>}
                  </div>
                )}
                <Problems list={allProblems} title={`${allProblems.length} row note${allProblems.length === 1 ? "" : "s"}: rows with a problem are skipped, the rest is imported`} />
                <button type="button" className={`btn ${mode === "replace" ? "btn-danger" : "btn-ember"} h-12 w-full text-base`} disabled={Boolean(busy)} onClick={run}>
                  {busy ? `Importing ${busy}…` : mode === "replace" ? `Replace stock: import ${parsed.rows.length} rows` : `Import ${parsed.rows.length} rows`}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

const qtyLabel = (p: Parsed, qtyAs: "strip" | "unit") => (p.qtyCol === "strips" || (p.qtyCol === "ask" && qtyAs === "strip") ? "strips" : "tablets");

function Problems({ list, title }: { list: string[]; title: string }) {
  if (!list.length) return null;
  return (
    <div className="rounded-2xl bg-amber-soft p-3 text-amber">
      <p className="font-semibold">
        <Warning size={16} weight="fill" className="mr-1 inline" />
        {title}
      </p>
      <ul className="mt-1 max-h-40 list-disc overflow-auto pl-5 text-xs">
        {list.slice(0, 100).map((w, i) => (
          <li key={i}>{w}</li>
        ))}
        {list.length > 100 && <li>and {list.length - 100} more</li>}
      </ul>
    </div>
  );
}

// ─── Clear stock (admin) ──────────────────────────────────────────────────

type ClearPreview = { medicines: number; active: number; used: number; inBills: number; deletable: number; codesDeletable: number; stock: { batches: number; units: number; strips: number; value: number } };
type ClearReply = { mode: "zero" | "delete"; cleared: ClearPreview["stock"]; deleted: { medicines: number; codes: number } | null; hidden: number };

function ClearFlow({ onClose, onBack, onDownload, downloading }: { onClose: () => void; onBack: () => void; onDownload: () => void; downloading: boolean }) {
  const toast = useToast();
  const pv = useAsync(() => get<ClearPreview>("/pharmacy/stock/clear/preview"), []);
  const [mode, setMode] = useState<"zero" | "delete" | null>(null);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<ClearReply | null>(null);
  const need = mode === "delete" ? "DELETE" : "ZERO";
  const p = pv.data;
  const n = (x: number) => x.toLocaleString("en-IN");
  const meds = (x: number) => `${n(x)} medicine${x === 1 ? "" : "s"}`;

  if (done)
    return (
      <Sheet open onClose={onClose} title="Stock cleared">
        <div className="space-y-4 text-sm">
          <div className="rounded-3xl bg-sage-soft p-5 text-center">
            <CheckCircle size={40} weight="fill" className="mx-auto text-sage" />
            <p className="display mt-2 text-2xl">{done.mode === "zero" ? "All stock is now 0" : "Medicines deleted"}</p>
            <p className="num mt-2 text-ink-2">
              {n(done.cleared.batches)} batches set to 0 ({n(done.cleared.units)} units, {rupee(done.cleared.value)} at MRP).
              {done.deleted ? ` ${meds(done.deleted.medicines)} and ${n(done.deleted.codes)} QR / barcodes deleted.` : ""}
              {done.mode === "delete" && done.hidden ? ` ${meds(done.hidden)} used before (bills, purchases, orders or counts) ${done.hidden === 1 ? "is" : "are"} hidden, kept for old bills.` : ""}
            </p>
          </div>
          <button type="button" className="btn btn-primary w-full" onClick={onClose}>
            Done
          </button>
        </div>
      </Sheet>
    );

  return (
    <Sheet open onClose={onClose} title="Clear stock">
      <div className="space-y-4 text-sm">
        <Back onBack={onBack} />
        {!p ? (
          <Skeleton className="h-24" />
        ) : (
          <p className="num rounded-2xl bg-paper-2 p-3 text-ink-2">
            Now: <b>{meds(p.active)}</b>, <b>{n(p.stock.batches)} batches</b> in stock, {n(p.stock.units)} units (about {n(p.stock.strips)} strips), value <b>{rupee(p.stock.value)}</b> at MRP · {n(p.inBills)} used in bills
          </p>
        )}
        <button type="button" className="btn btn-primary h-12 w-full text-base" disabled={downloading} onClick={onDownload}>
          <DownloadSimple size={20} /> {downloading ? "Preparing…" : "Download stock first"}
          <Hi>पहले स्टॉक डाउनलोड करें</Hi>
        </button>
        <div className="grid gap-2">
          {(["zero", "delete"] as const).map((m) => (
            <button key={m} type="button" onClick={() => (setMode(m), setWord(""))} className={`rounded-2xl p-4 text-left ring-2 ${mode === m ? "bg-ember-soft ring-ember" : "bg-card ring-rule hover:ring-rule-strong"}`}>
              <span className="block text-base font-semibold">{m === "zero" ? "Make all stock zero" : "Delete all medicines and stock"}</span>
              <span lang="hi" className="block text-xs text-muted">
                {m === "zero" ? "सारा स्टॉक शून्य करें" : "सारी दवाइयाँ और स्टॉक हटाएँ"}
              </span>
              <span className="mt-1 block text-ink-2">
                {m === "zero"
                  ? "Every batch becomes 0. Medicines, QR codes, prices and history stay. Use this before importing a fresh stock count."
                  : p
                    ? `Deletes ${meds(p.deletable)} with their batches, QR / barcodes and history. ${p.used ? `${meds(p.used)} used in bills, purchases, orders or counts ${p.used === 1 ? "is" : "are"} hidden instead (stock 0), so old bills stay correct.` : "None of them was used in a bill."} Printed QR labels of deleted medicines stop working.`
                    : "Deletes the medicine list with batches and QR codes."}
              </span>
            </button>
          ))}
        </div>
        {mode && (
          <form
            className="space-y-3 rounded-2xl bg-ember-soft p-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                setDone(await post<ClearReply>("/pharmacy/stock/clear", { mode, confirm: word }));
              } catch (err) {
                toast(err instanceof Error ? err.message : String(err), "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="block">
              <span className="label text-ember-deep">
                Type {need} to confirm<Hi>पुष्टि के लिए {need} लिखें</Hi>
              </span>
              <input className="input num tracking-widest uppercase" value={word} onChange={(e) => setWord(e.target.value)} autoComplete="off" placeholder={need} />
            </label>
            <button type="submit" className="btn btn-ember h-12 w-full text-base" disabled={busy || word.trim().toUpperCase() !== need}>
              <Trash size={20} /> {busy ? "Working…" : mode === "zero" ? "Make all stock zero" : "Delete all medicines and stock"}
            </button>
          </form>
        )}
      </div>
    </Sheet>
  );
}
