/**
 * Our own QR sticker for Daksh Medical Store, laid out like the stickers the
 * owner already uses (50 × 25 mm on the strip):
 *
 *   DOXINATE PLUS TAB                ← name + strength, bold caps, 1–2 lines
 *   ┌──────┐  [ STRIP ]              ← STRIP or BOX ×10, printed white on black
 *   │  QR  │  Rs 34.88
 *   │      │  Exp: 04/29
 *   └──────┘  B: DAM2610
 *   DK0000123 Daksh Medical Store
 *
 * The QR holds only the DK code (parseScan reads it like a typed code), ECC M,
 * 2-module quiet zone. "DK" + 7 digits fits QR version 1 (21 modules), so the
 * symbol is 25 modules with the quiet zone. Module sizes are whole dots of a
 * 203 dpi thermal printer (0.125 mm): 5 dots = 15.6 mm on 25 mm labels.
 * Everything that must print (QR, the black tag) is SVG: browsers leave CSS
 * backgrounds out of the print unless "Background graphics" is ticked.
 */
import { useMemo, type CSSProperties } from "react";
import { renderSVG } from "uqr";

export type QrLabelData = {
  code: string;
  kind: "strip" | "box";
  name: string;
  strength?: string;
  /** Strip (pack) MRP for a strip label, box MRP for a box label. */
  mrp?: number | null;
  /** YYYY-MM */
  expiry?: string | null;
  batch?: string | null;
  boxStrips: number;
  form: string;
  packSize: number;
  unit: string;
  store?: string;
};
export type QrLabelSize = { w: number; h: number };

const DOT = 25.4 / 203;
const PT = 25.4 / 72;
const mmyy = (e?: string | null) => (e && /^\d{4}-\d{2}/.test(e) ? `${e.slice(5, 7)}/${e.slice(2, 4)}` : "");
const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The strength is left out when the brand name already says it ("Pregaba 75" + "75 mg"). */
export function labelName(name: string, strength?: string) {
  if (!strength) return name;
  const n = name.toLowerCase();
  const num = /^[\d.]+/.exec(strength.trim())?.[0];
  if (n.includes(strength.toLowerCase()) || (num && new RegExp(`(^|\\D)${num.replace(".", "\\.")}(\\D|$)`).test(n))) return name;
  return `${name} ${strength}`;
}

/** "STRIP", "BOTTLE" (one-unit packs), "PACK"; "BOX ×10". */
export function kindTag(d: Pick<QrLabelData, "kind" | "boxStrips" | "form" | "packSize" | "unit">) {
  if (d.kind === "box") return `BOX ×${d.boxStrips}`;
  if (d.form === "tablet" || d.form === "capsule") return "STRIP";
  return d.packSize === 1 && d.unit ? d.unit.toUpperCase().slice(0, 8) : "PACK";
}

/** QR module size (mm) for a label height: whole printer dots, as big as the height allows. */
export function qrModule(size: QrLabelSize) {
  if (size.h >= 30) return 6 * DOT; // 64 × 34 mm: 18.8 mm
  if (size.h >= 24) return 5 * DOT; // 50 / 38 × 25 mm: 15.6 mm
  return 4 * DOT; // 38.1 × 21.2 mm sheet labels: 12.5 mm
}

/** Biggest font (pt) that fits the name in at most 2 lines of the given box. */
function nameFont(text: string, widthMm: number, heightMm: number) {
  for (let pt = 10; pt > 5; pt -= 0.5) {
    // Bold capitals in Arial are about 0.68 em wide on average; words don't break, so allow 10 % waste.
    const perLine = widthMm / (0.68 * pt * PT);
    const lines = Math.ceil((text.length * 1.1) / perLine);
    if (lines <= 2 && lines * pt * PT * 1.06 <= heightMm) return pt;
  }
  return 5;
}

export function QrSvg({ value, moduleMm, className }: { value: string; moduleMm: number; className?: string }) {
  const { svg, modules } = useMemo(() => {
    const s = renderSVG(value, { ecc: "M", border: 2 });
    // renderSVG draws 10 px per module; the viewBox says how many modules.
    const n = Number(/viewBox="0 0 (\d+)/.exec(s)?.[1] ?? 250) / 10;
    return { svg: s.replace("<svg ", '<svg width="100%" height="100%" shape-rendering="crispEdges" '), modules: n };
  }, [value]);
  const side = `${modules * moduleMm}mm`;
  return <div className={className} style={{ width: side, height: side, flex: "none", lineHeight: 0 }} role="img" aria-label={`QR ${value}`} data-code={value} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** White text on a black box, as SVG so it prints without "Background graphics". */
function Tag({ text, heightMm }: { text: string; heightMm: number }) {
  const fs = heightMm * 0.72;
  const w = Math.max(heightMm * 2, text.length * fs * 0.68 + heightMm * 0.7);
  return (
    <svg width={`${w}mm`} height={`${heightMm}mm`} viewBox={`0 0 ${w} ${heightMm}`} style={{ display: "block", flex: "none" }} aria-label={text}>
      <rect width={w} height={heightMm} rx={heightMm * 0.12} fill="#000" />
      <text x={w / 2} y={heightMm * 0.76} textAnchor="middle" fontSize={fs} fontWeight={800} fontFamily="Arial, Helvetica, sans-serif" fill="#fff" letterSpacing={fs * 0.04}>
        {text}
      </text>
    </svg>
  );
}

export function QrLabel({ label, size }: { label: QrLabelData; size: QrLabelSize }) {
  const small = size.h < 24;
  const big = size.h >= 30;
  const padX = small ? 1 : 1.3;
  const padY = small ? 0.6 : 0.7;
  const mod = qrModule(size);
  const qr = 25 * mod;
  const codePt = big ? 6.5 : small ? 5 : 5.5;
  const codeH = codePt * PT * 1.15;
  const name = labelName(label.name, label.strength).toUpperCase();
  const nameH = size.h - 2 * padY - qr - codeH;
  const namePt = nameFont(name, size.w - 2 * padX, nameH);
  const rightW = size.w - 2 * padX - qr - 0.8;
  const f = (pt: number) => `${big ? pt * 1.25 : pt}pt`;
  const line: CSSProperties = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: `${rightW}mm` };
  const tag = kindTag(label);
  return (
    <div
      className="qr-label"
      data-kind={label.kind}
      style={{
        width: `${size.w}mm`,
        height: `${size.h}mm`,
        padding: `${padY}mm ${padX}mm`,
        boxSizing: "border-box",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        background: "#fff",
        color: "#000",
        fontFamily: "Arial, Helvetica, sans-serif",
      }}
    >
      <div
        style={{
          height: `${nameH}mm`,
          flex: "none",
          fontSize: `${namePt}pt`,
          lineHeight: 1.06,
          fontWeight: 800,
          letterSpacing: "0.01em",
          display: "-webkit-box",
          WebkitLineClamp: 2,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
          wordBreak: "break-word",
        }}
      >
        {name}
      </div>
      <div style={{ display: "flex", gap: "0.8mm", flex: "1 1 auto", minHeight: 0 }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", flex: "none", width: `${qr}mm` }}>
          <QrSvg value={label.code} moduleMm={mod} />
          <div style={{ fontFamily: "ui-monospace, Menlo, Consolas, monospace", fontWeight: 700, fontSize: `${codePt}pt`, lineHeight: 1.1, letterSpacing: "0.04em", whiteSpace: "nowrap" }}>{label.code}</div>
        </div>
        <div style={{ minWidth: 0, flex: "1 1 auto", display: "flex", flexDirection: "column", justifyContent: "center", gap: small ? "0.3mm" : "0.5mm", paddingTop: `${mod * 1.5}mm`, paddingBottom: `${mod}mm` }}>
          <Tag text={tag} heightMm={big ? 4.2 : small ? 2.9 : 3.4} />
          {label.mrp != null && <div style={{ ...line, fontSize: f(small ? 7 : 8), fontWeight: 800 }}>Rs {money(label.mrp)}</div>}
          {label.expiry && <div style={{ ...line, fontSize: f(small ? 5.5 : 6.5), fontWeight: 700 }}>Exp: {mmyy(label.expiry)}</div>}
          {label.batch && <div style={{ ...line, fontSize: f(small ? 5.5 : 6.5), fontWeight: 700 }}>B: {label.batch}</div>}
          {label.store && <div style={{ ...line, fontSize: f(small ? 4 : 4.5), textTransform: "uppercase", letterSpacing: "0.02em" }}>{label.store}</div>}
        </div>
      </div>
    </div>
  );
}
