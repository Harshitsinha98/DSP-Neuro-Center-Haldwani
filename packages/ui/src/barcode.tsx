/**
 * Our own barcode stickers for Daksh Medical Store (packs that came without a
 * company barcode). Sizes are in millimetres so the print comes out the same on
 * a thermal label roll and on an A4 label sheet.
 *
 * Bar width: 0.25 mm is 2 dots on a 203 dpi thermal printer and ~6 dots at
 * 600 dpi, the thinnest that still scans reliably from a phone; wider labels get
 * 0.375 mm (3 dots at 203 dpi). Whole-dot widths keep every bar the same width.
 */
import { code128Bars } from "@dsp/shared";
import type { CSSProperties } from "react";

export function Code128({
  value,
  height = 10,
  moduleWidth = 0.25,
  showText = false,
  className,
  unit = "mm",
}: {
  value: string;
  /** Bar height (same unit as moduleWidth). */
  height?: number;
  /** Width of the thinnest bar. */
  moduleWidth?: number;
  showText?: boolean;
  className?: string;
  unit?: "mm" | "px";
}) {
  const { bars, modules } = code128Bars(value);
  // Everything inside the SVG is in modules; the outer size sets the real width.
  const barH = height / moduleWidth;
  const textH = showText ? Math.max(8, barH * 0.28) : 0;
  const total = barH + textH;
  const d = bars.map(([x, w]) => `M${x} 0h${w}v${barH}h${-w}z`).join("");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      width={`${modules * moduleWidth}${unit}`}
      height={`${total * moduleWidth}${unit}`}
      viewBox={`0 0 ${modules} ${total}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`Barcode ${value}`}
      data-code={value}
    >
      <rect width={modules} height={total} fill="#fff" />
      <path d={d} fill="#000" />
      {showText && (
        <text x={modules / 2} y={total - textH * 0.12} textAnchor="middle" fontSize={textH * 0.95} fontFamily="ui-monospace, Menlo, Consolas, monospace" letterSpacing={textH * 0.08} fill="#000">
          {value}
        </text>
      )}
    </svg>
  );
}

export type BarcodeLabelData = {
  code: string;
  name: string;
  strength?: string;
  batch?: string;
  /** YYYY-MM */
  expiry?: string;
  mrpPack?: number | null;
  mrpUnit?: number | null;
  packSize?: number;
  unit?: string;
  /** Store name printed small at the top. */
  store?: string;
  /** "STRIP" / "BOX ×10": which pack the sticker goes on. */
  tag?: string;
};
/** Label size in mm. */
export type LabelSize = { w: number; h: number };

const money = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const mmyy = (e?: string) => (e && /^\d{4}-\d{2}/.test(e) ? `${e.slice(5, 7)}/${e.slice(2, 4)}` : "");

/**
 * Bar width that fits the code in the label width (minus 1.5 mm padding each side).
 * Only whole printer dots at 203 dpi (0.125 mm): 0.375 mm (3 dots) when it fits, else 0.25 mm (2 dots).
 */
export function labelModuleWidth(code: string, size: LabelSize) {
  const { modules } = code128Bars(code);
  return modules * 0.375 <= size.w - 3 ? 0.375 : 0.25;
}

/** The strength is left out when the brand name already says it ("Pregaba 75" + "75 mg"). */
function nameWithStrength(name: string, strength?: string) {
  if (!strength) return name;
  const n = name.toLowerCase();
  const num = /^[\d.]+/.exec(strength.trim())?.[0];
  if (n.includes(strength.toLowerCase()) || (num && new RegExp(`(^|\\D)${num.replace(".", "\\.")}(\\D|$)`).test(n))) return name;
  return `${name} ${strength}`;
}

/**
 * One sticker: store, medicine (2 lines max), batch + expiry, MRP, barcode and its text.
 * Heights are budgeted so the text never runs into the bars (25 mm: ~14 mm text, 9 mm code).
 */
export function BarcodeLabel({ label, size }: { label: BarcodeLabelData; size: LabelSize }) {
  const small = size.h < 24; // 38.1 × 21.2 mm sheet labels
  const big = size.h >= 30; // 64 × 34 mm
  const mw = labelModuleWidth(label.code, size);
  const barH = small ? 6.5 : big ? 10 : 7;
  const fs = (pt: number) => `${big ? pt * 1.2 : pt}pt`;
  const name = nameWithStrength(label.name, label.strength);
  const pack = label.packSize && label.packSize > 1;
  const line: CSSProperties = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
  return (
    <div
      className="barcode-label"
      style={{
        width: `${size.w}mm`,
        height: `${size.h}mm`,
        padding: "1mm 1.5mm",
        boxSizing: "border-box",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: "#fff",
        color: "#000",
        fontFamily: "Arial, Helvetica, sans-serif",
        lineHeight: 1.12,
      }}
    >
      {/* Clipped rather than pushed into the barcode if a printer font runs larger. */}
      <div style={{ minHeight: 0, flex: "1 1 auto", overflow: "hidden" }}>
        {label.store && !small && <div style={{ ...line, fontSize: fs(4.5), letterSpacing: "0.02em", textTransform: "uppercase" }}>{label.store}</div>}
        <div
          style={{
            fontSize: fs(small ? 6.5 : 7),
            fontWeight: 700,
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            wordBreak: "break-word",
          }}
        >
          {name}
        </div>
        <div style={{ ...line, fontSize: fs(5.5), display: "flex", justifyContent: "space-between", gap: "1mm" }}>
          <span style={line}>
            {label.tag && <b>{label.tag} </b>}
            {label.batch ? `B: ${label.batch}` : ""}
          </span>
          <span>{label.expiry ? `Exp ${mmyy(label.expiry)}` : ""}</span>
        </div>
        {label.mrpPack != null && (
          <div style={{ ...line, fontSize: fs(small ? 5.5 : 6) }}>
            <b>MRP {money(label.mrpPack)}</b>
            {pack && label.mrpUnit != null && (
              <span>
                {" "}
                /{label.packSize} {label.unit ?? ""} · {money(label.mrpUnit)}/{label.unit ?? "unit"}
              </span>
            )}
          </div>
        )}
      </div>
      <div style={{ display: "flex", justifyContent: "center", flex: "none", paddingTop: "0.5mm" }}>
        <Code128 value={label.code} height={barH} moduleWidth={mw} showText />
      </div>
    </div>
  );
}
