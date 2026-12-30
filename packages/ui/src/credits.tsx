/**
 * Credits shared by the website and the staff portal:
 * - PoweredByInfiskies: the animated "Powered by Infiskies" line under the logo in the
 *   navbar (same design as the Linda Donkers site: infinity mark that draws in, a light
 *   comet looping it, letters that ripple, and a scramble on hover).
 * - MadeBy: "Created with ❤️ by Harshit Sinha" for the footer; the name links to
 *   harshitsinha.com without looking like a link.
 * Styles are plain CSS shipped with the component (prefix .ifx), so they work in both
 * apps whatever Tailwind scans.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const CSS = `
.ifx{--ifx-a:#4fb0e8;--ifx-b:#1d7fc4;--ifx-c:#0b4f8a;--ifx-base:#15171c;--ifx-dim:rgba(21,23,28,.45);--ifx-dim-h:rgba(21,23,28,.75);--ifx-stroke:#0b0b0b;
  display:inline-flex;width:fit-content;align-items:center;gap:.3em;white-space:nowrap;font-size:.5rem;font-weight:600;text-transform:uppercase;letter-spacing:.28em;line-height:1;text-decoration:none;color:inherit}
@media (min-width:640px){.ifx{font-size:.54rem;letter-spacing:.3em}}
.ifx--light{--ifx-a:#7dd3fc;--ifx-b:#bae6fd;--ifx-c:#e0f2fe;--ifx-base:#f7f4ee;--ifx-dim:rgba(247,244,238,.55);--ifx-dim-h:rgba(247,244,238,.85);--ifx-stroke:#f7f4ee}
.ifx-by{color:var(--ifx-dim);transition:color .3s}
.ifx:hover .ifx-by,.ifx:focus-visible .ifx-by{color:var(--ifx-dim-h)}
.ifx-word{position:relative;display:inline-flex;font-weight:700}
@keyframes ifx-wave{0%,60%,100%{transform:translateY(0) scale(1);color:var(--ifx-base);text-shadow:none}15%{transform:translateY(-3px) scale(1.18);color:var(--ifx-a);text-shadow:0 0 6px var(--ifx-a)}30%{transform:translateY(1px) scale(1);color:var(--ifx-b);text-shadow:0 0 4px var(--ifx-b)}45%{transform:translateY(0);color:var(--ifx-c)}}
.ifx-letter{display:inline-block;min-width:.62em;text-align:center;color:var(--ifx-base);animation:ifx-wave 2.6s cubic-bezier(.34,1.56,.64,1) infinite;will-change:transform}
.ifx:hover .ifx-letter{animation-duration:1.1s}
.ifx-mark{height:1.45em;width:2.9em;flex-shrink:0;overflow:visible;transition:transform .5s cubic-bezier(.34,1.56,.64,1)}
.ifx:hover .ifx-mark{transform:scale(1.15) rotate(-6deg)}
@keyframes ifx-draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
.ifx-mark-line{stroke:var(--ifx-stroke);stroke-dasharray:1;stroke-dashoffset:1;animation:ifx-draw 1.6s cubic-bezier(.65,0,.35,1) .4s forwards}
@keyframes ifx-breathe{0%,100%{opacity:.75}50%{opacity:1}}
.ifx-mark-fill{animation:ifx-breathe 2.6s ease-in-out infinite}
@keyframes ifx-comet{to{stroke-dashoffset:-100}}
.ifx-mark-comet{stroke:#fff;stroke-dasharray:14 86;filter:drop-shadow(0 0 2px #4fb0e8) drop-shadow(0 0 4px #4fb0e8);animation:ifx-comet 2.2s linear infinite}
.ifx:hover .ifx-mark-comet{animation-duration:.9s}
.ifx-underline{position:absolute;left:0;right:.3em;bottom:-3px;height:1px;background:linear-gradient(90deg,var(--ifx-a),var(--ifx-b),var(--ifx-c));transform:scaleX(0);transform-origin:left;transition:transform .5s cubic-bezier(.22,1,.36,1)}
.ifx:hover .ifx-underline,.ifx:focus-visible .ifx-underline{transform:scaleX(1)}
@media (prefers-reduced-motion:reduce){.ifx-letter,.ifx-mark-fill,.ifx-mark-comet{animation:none}.ifx-mark-line{animation:none;stroke-dashoffset:0}}
.made-by{display:inline-flex;align-items:center;gap:.35em;white-space:nowrap}
.made-by a{color:inherit;text-decoration:none;font:inherit;cursor:pointer}
.made-by a:hover,.made-by a:focus-visible{color:inherit;text-decoration:none}
@keyframes made-by-beat{0%,100%{transform:scale(1)}15%{transform:scale(1.25)}30%{transform:scale(1)}45%{transform:scale(1.15)}}
.made-by-heart{display:inline-block;font-family:"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif;animation:made-by-beat 1.6s ease-in-out infinite}
@media (prefers-reduced-motion:reduce){.made-by-heart{animation:none}}
`;

/** One <style> per component type is enough; React de-duplicates nothing, so keep it tiny. */
function Styles() {
  return <style>{CSS}</style>;
}

const BRAND = "INFISKIES";
const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#%&*+=<>/";

/** Hover "decode" effect: letters scramble, then lock in left to right. */
function useScramble(target: string) {
  const [text, setText] = useState(target);
  const timer = useRef<number | null>(null);
  const run = useCallback(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    if (timer.current) window.clearInterval(timer.current);
    let frame = 0;
    timer.current = window.setInterval(() => {
      frame++;
      const locked = Math.floor(frame / 2);
      setText(
        target
          .split("")
          .map((c, i) => (i < locked ? c : GLYPHS[Math.floor(Math.random() * GLYPHS.length)]))
          .join(""),
      );
      if (locked >= target.length && timer.current) {
        window.clearInterval(timer.current);
        timer.current = null;
      }
    }, 40);
  }, [target]);
  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
    },
    [],
  );
  return [text, run] as const;
}

/** Infiskies infinity path (figure-eight crossing at the centre). */
const INFINITY =
  "M50 25 C42 14 32 8 22 8 C12 8 6 16 6 25 C6 34 12 42 22 42 C32 42 42 36 50 25 C58 14 68 8 78 8 C88 8 94 16 94 25 C94 34 88 42 78 42 C68 42 58 36 50 25 Z";

function InfiskiesMark({ light }: { light: boolean }) {
  const id = light ? "ifx-fill-l" : "ifx-fill";
  return (
    <svg viewBox="0 0 100 50" aria-hidden="true" className="ifx-mark">
      <defs>
        <linearGradient id={id} x1="0" x2="1">
          <stop offset="0%" stopColor="#7cc8f2" />
          <stop offset="50%" stopColor="#4fb0e8" />
          <stop offset="100%" stopColor="#7cc8f2" />
        </linearGradient>
      </defs>
      <path className="ifx-mark-fill" d={INFINITY} fill={`url(#${id})`} />
      <path className="ifx-mark-line" d={INFINITY} pathLength={1} fill="none" strokeWidth={7} strokeLinejoin="round" />
      <path className="ifx-mark-comet" d={INFINITY} pathLength={100} fill="none" strokeWidth={4} strokeLinecap="round" />
    </svg>
  );
}

/** Animated "Powered by Infiskies" credit for just beneath the logo. `light` = on a dark background. */
export function PoweredByInfiskies({ light = false, className = "" }: { light?: boolean; className?: string }) {
  const [text, scramble] = useScramble(BRAND);
  return (
    <>
      <Styles />
      <a
        href="https://infiskies.com"
        target="_blank"
        rel="noopener noreferrer"
        onMouseEnter={scramble}
        onFocus={scramble}
        className={`ifx ${light ? "ifx--light" : ""} ${className}`}
        aria-label="Powered by Infiskies"
      >
        <span aria-hidden="true" className="ifx-by">
          Powered by
        </span>
        <InfiskiesMark light={light} />
        <span aria-hidden="true" className="ifx-word">
          {text.split("").map((c, i) => (
            <span key={i} className="ifx-letter" style={{ animationDelay: `${i * 0.11}s` }}>
              {c}
            </span>
          ))}
          <span className="ifx-underline" />
        </span>
      </a>
    </>
  );
}

/** "Created with ❤️ by Harshit Sinha"; the name opens harshitsinha.com but looks like plain text. */
export function MadeBy({ className = "" }: { className?: string }) {
  return (
    <>
      <Styles />
      <span className={`made-by ${className}`}>
        Created with
        <span className="made-by-heart" role="img" aria-label="love">
          ❤️
        </span>
        by
        <a href="https://harshitsinha.com" target="_blank" rel="noopener">
          Harshit Sinha
        </a>
      </span>
    </>
  );
}
