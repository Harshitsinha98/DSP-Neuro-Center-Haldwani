/**
 * Clinic photo gallery: category tabs, a masonry grid and a full-screen
 * viewer (arrow keys, swipe, Esc). `limit` turns it into the homepage preview.
 */
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GALLERY, GALLERY_CATS, type GalleryCat } from "../../data/gallery";

type Lang = "hi" | "en";
const src = (s: string, w: 640 | 1280) => `/photos/gallery/${s}-${w}.webp`;
const COPY = {
  hi: { close: "बंद करें", prev: "पिछली फ़ोटो", next: "अगली फ़ोटो", of: "में से", open: "बड़ा देखें" },
  en: { close: "Close", prev: "Previous photo", next: "Next photo", of: "of", open: "View larger" },
} as const;

export default function Gallery({ lang, limit, tabs = true, pick }: { lang: Lang; limit?: number; tabs?: boolean; pick?: string[] }) {
  const c = COPY[lang];
  const [cat, setCat] = useState<GalleryCat | "all">("all");
  const [open, setOpen] = useState<number | null>(null);
  const reduce = useReducedMotion();
  const list = useMemo(() => {
    const base = pick ? pick.map((s) => GALLERY.find((p) => p.src === s)!).filter(Boolean) : GALLERY;
    const l = cat === "all" ? base : base.filter((p) => p.cat === cat);
    return limit ? l.slice(0, limit) : l;
  }, [cat, limit, pick]);

  return (
    <div>
      {tabs && (
        <div role="tablist" aria-label={lang === "hi" ? "फ़ोटो की श्रेणी" : "Photo category"} className="no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {GALLERY_CATS.map((t) => {
            const on = cat === t.key;
            const n = t.key === "all" ? GALLERY.length : GALLERY.filter((p) => p.cat === t.key).length;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setCat(t.key)}
                className={`relative flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors ${on ? "text-paper" : "text-ink-2 ring-1 ring-rule-strong hover:bg-paper-2"}`}
              >
                {on && <motion.span layoutId={`gal-tab-${limit ?? "all"}`} className="absolute inset-0 rounded-full bg-ink" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
                <span className="relative">{t.label[lang]}</span>
                <span className={`num relative text-xs ${on ? "text-paper/60" : "text-faint"}`}>{n}</span>
              </button>
            );
          })}
        </div>
      )}

      <motion.ul layout={!reduce} className="mt-6 columns-2 gap-3 sm:gap-4 md:columns-3 xl:columns-4">
        <AnimatePresence mode="popLayout" initial={false}>
          {list.map((p, i) => (
            <motion.li
              key={p.src}
              layout={!reduce}
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
              className="mb-3 break-inside-avoid sm:mb-4"
            >
              <button type="button" onClick={() => setOpen(i)} className="group relative block w-full overflow-hidden rounded-2xl bg-paper-2 text-left sm:rounded-[1.25rem]" aria-label={`${p.alt[lang]} · ${c.open}`}>
                <img
                  src={src(p.src, 640)}
                  alt={p.alt[lang]}
                  loading="lazy"
                  decoding="async"
                  className={`w-full object-cover transition-transform duration-[900ms] ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.04] ${p.shape === "portrait" ? "aspect-[3/4]" : "aspect-[4/3]"}`}
                />
                <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink/75 via-ink/20 to-transparent px-3.5 pt-10 pb-3 text-[0.82rem] font-medium text-white opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-visible:opacity-100 max-sm:opacity-100 max-sm:text-[0.72rem]">
                  {p.alt[lang]}
                </span>
              </button>
            </motion.li>
          ))}
        </AnimatePresence>
      </motion.ul>

      <Viewer lang={lang} list={list} index={open} onClose={() => setOpen(null)} onIndex={setOpen} />
    </div>
  );
}

function Viewer({ lang, list, index, onClose, onIndex }: { lang: Lang; list: typeof GALLERY; index: number | null; onClose: () => void; onIndex: (i: number) => void }) {
  const c = COPY[lang];
  const touch = useRef<number | null>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const go = useCallback((d: number) => index !== null && onIndex((index + d + list.length) % list.length), [index, list.length, onIndex]);

  useEffect(() => {
    if (index === null) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    addEventListener("keydown", onKey);
    document.documentElement.style.overflow = "hidden";
    (window as unknown as { lenis?: { stop(): void } }).lenis?.stop();
    setTimeout(() => closeBtn.current?.focus(), 30);
    return () => {
      removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = "";
      (window as unknown as { lenis?: { start(): void } }).lenis?.start();
      prev?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index === null]);

  useEffect(() => {
    if (index === null) return;
    // Warm the neighbours so swiping feels instant.
    for (const d of [1, -1]) {
      const p = list[(index + d + list.length) % list.length];
      if (p) new Image().src = src(p.src, 1280);
    }
  }, [index, list]);

  const p = index !== null ? list[index] : null;
  return (
    <AnimatePresence>
      {p && (
        <motion.div
          className="fixed inset-0 z-[100] flex flex-col bg-[#0d0e11]/96 text-paper backdrop-blur"
          role="dialog"
          aria-modal="true"
          aria-label={p.alt[lang]}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
          onTouchEnd={(e) => {
            const x = e.changedTouches[0]?.clientX;
            if (touch.current != null && x != null && Math.abs(x - touch.current) > 50) go(x < touch.current ? 1 : -1);
            touch.current = null;
          }}
        >
          <div className="flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
            <p className="num text-sm text-paper/60">
              {index! + 1} {c.of} {list.length}
            </p>
            <button ref={closeBtn} type="button" onClick={onClose} className="grid size-11 place-items-center rounded-full bg-white/10 hover:bg-white/20" aria-label={c.close}>
              <svg width="18" height="18" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
                <path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z" />
              </svg>
            </button>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center px-3 sm:px-20" onClick={(e) => e.target === e.currentTarget && onClose()}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.img
                key={p.src}
                src={src(p.src, 1280)}
                alt={p.alt[lang]}
                className="max-h-full max-w-full rounded-xl object-contain shadow-2xl"
                initial={{ opacity: 0, scale: 0.985 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.985 }}
                transition={{ duration: 0.25 }}
              />
            </AnimatePresence>
            {[
              [-1, c.prev, "left-2 sm:left-6", "M165.66,202.34a8,8,0,0,1-11.32,11.32l-80-80a8,8,0,0,1,0-11.32l80-80a8,8,0,0,1,11.32,11.32L91.31,128Z"],
              [1, c.next, "right-2 sm:right-6", "M181.66,133.66l-80,80a8,8,0,0,1-11.32-11.32L164.69,128,90.34,53.66a8,8,0,0,1,11.32-11.32l80,80A8,8,0,0,1,181.66,133.66Z"],
            ].map(([d, label, pos, path]) => (
              <button key={String(d)} type="button" onClick={() => go(d as number)} className={`absolute top-1/2 ${pos} hidden size-12 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 sm:grid`} aria-label={label as string}>
                <svg width="20" height="20" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
                  <path d={path as string} />
                </svg>
              </button>
            ))}
          </div>
          <p className="px-4 py-4 text-center text-paper/85 sm:pb-6">{p.alt[lang]}</p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
