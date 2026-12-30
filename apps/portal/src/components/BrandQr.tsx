/**
 * The clinic's branded QR code: rounded ink dots, ember corner "eyes" and the
 * DSP mark in the middle. Error correction H (30 %) so the logo in the centre
 * (about 5 % of the area) never stops it from scanning.
 */
import { useMemo } from "react";
import { encode } from "uqr";

const INK = "#15171c";
const EMBER = "#d6431c";

export function BrandQr({ value, className = "", title = "QR code" }: { value: string; className?: string; title?: string }) {
  const svg = useMemo(() => {
    const qr = encode(value, { ecc: "H", border: 0 });
    const n = qr.size;
    const q = 2; // quiet zone in modules
    const W = n + q * 2;
    // Free square in the middle for the logo (odd number of modules, ~22 % of the side).
    let hole = Math.round(n * 0.22);
    if (hole % 2 === 0) hole += 1;
    const h0 = (n - hole) / 2;
    const inHole = (x: number, y: number) => x >= h0 - 0.5 && x < h0 + hole - 0.5 && y >= h0 - 0.5 && y < h0 + hole - 0.5;
    // The three 7×7 finder patterns are drawn separately as rounded "eyes".
    const inEye = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
    let dots = "";
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (!qr.data[y]![x] || inEye(x, y) || inHole(x, y)) continue;
        dots += `<rect x="${x + q + 0.08}" y="${y + q + 0.08}" width="0.84" height="0.84" rx="0.3"/>`;
      }
    }
    const eye = (ex: number, ey: number) =>
      `<rect x="${ex + q + 0.5}" y="${ey + q + 0.5}" width="6" height="6" rx="1.7" fill="none" stroke="${INK}" stroke-width="1"/>` +
      `<rect x="${ex + q + 2}" y="${ey + q + 2}" width="3" height="3" rx="0.9" fill="${EMBER}"/>`;
    const c = W / 2;
    const r = hole / 2;
    // DSP mark (same as the website logo): circle, spine line, three ribs, ember dot.
    const s = (r * 2 * 0.78) / 34; // logo is drawn on a 34-unit box
    const logo = `<g transform="translate(${c - 17 * s} ${c - 17 * s}) scale(${s})" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linecap="round">
      <circle cx="17" cy="17" r="15.5"/>
      <path d="M17 6.5v21M12 10.5c3 1.8 7 1.8 10 0M11 16c3.6 2 8.4 2 12 0M12 21.5c3 1.8 7 1.8 10 0"/>
      <circle cx="17" cy="6.5" r="2.4" fill="${EMBER}" stroke="none"/>
    </g>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${W}" shape-rendering="geometricPrecision" role="img" aria-label="${title}">
      <rect width="${W}" height="${W}" fill="#fff"/>
      <g fill="${INK}">${dots}</g>
      ${eye(0, 0)}${eye(n - 7, 0)}${eye(0, n - 7)}
      <rect x="${c - r + 0.15}" y="${c - r + 0.15}" width="${r * 2 - 0.3}" height="${r * 2 - 0.3}" rx="${r * 0.45}" fill="#fff"/>
      ${logo}
    </svg>`;
  }, [value, title]);
  return <div className={`[&>svg]:block [&>svg]:h-full [&>svg]:w-full ${className}`} dangerouslySetInnerHTML={{ __html: svg }} />;
}
