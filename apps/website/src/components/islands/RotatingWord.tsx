import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./RotatingWord.css";

/**
 * Word in the hero headline that cycles (दिमाग़ → रीढ़ → नसों). The box width
 * animates to each word so the rest of the line slides smoothly instead of
 * jumping. Purely visual: the <h1> carries the full sentence for screen
 * readers and search engines, so this whole element is aria-hidden.
 * Reduced motion: shows the first word only.
 */
export default function RotatingWord({ words, interval = 2600, className = "" }: { words: string[]; interval?: number; className?: string }) {
  const [i, setI] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const [widths, setWidths] = useState<number[] | null>(null);
  const refs = useRef<(HTMLSpanElement | null)[]>([]);

  // Measure after fonts load: Devanagari display fonts arrive late and change widths.
  useLayoutEffect(() => {
    const measure = () => setWidths(refs.current.map((el) => (el ? el.getBoundingClientRect().width : 0)));
    measure();
    document.fonts?.ready.then(measure);
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, []);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || words.length < 2) return;
    let id: number | undefined;
    let timer: number | undefined;
    const tick = () => {
      setI((cur) => {
        setPrev(cur);
        return (cur + 1) % words.length;
      });
    };
    const start = () => {
      stop();
      // First change only after the headline has risen in.
      timer = window.setTimeout(() => {
        tick();
        id = window.setInterval(tick, interval);
      }, interval);
    };
    const stop = () => {
      clearTimeout(timer);
      clearInterval(id);
    };
    const onVis = () => (document.visibilityState === "hidden" ? stop() : start());
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [words.length, interval]);

  const w = widths?.[i];
  return (
    <span className={`rw ${className}`} style={w ? { width: `${Math.ceil(w)}px` } : undefined} aria-hidden="true">
      <span className="rw-sizer">{words[0]}</span>
      {words.map((word, k) => (
        <span
          key={word}
          ref={(el) => {
            refs.current[k] = el;
          }}
          className="rw-word"
          data-state={k === i ? "in" : k === prev ? "out" : "idle"}
        >
          {word}
        </span>
      ))}
      <svg className="rw-line" key={i} viewBox="0 0 200 12" preserveAspectRatio="none" aria-hidden="true">
        <path d="M3 8.5C38 3.5 74 3 104 5.2S165 9.8 197 5" pathLength="1" />
      </svg>
    </span>
  );
}
