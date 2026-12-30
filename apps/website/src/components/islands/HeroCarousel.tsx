import { useCallback, useEffect, useRef, useState } from "react";
import "./HeroCarousel.css";

export type HeroSlide = {
  src: string;
  srcSet?: string;
  alt: string;
  /** CSS object-position so faces stay in frame at every aspect ratio. */
  focus?: string;
  /** Caption chip (portrait tile): name + degrees/role. */
  title?: string;
  sub?: string;
  /** Caption chip links here when set (e.g. "#team"). */
  href?: string;
  /** Room name (landscape tile). */
  label?: string;
};

type Labels = { region: string; slide: string; pause: string; play: string };

/**
 * Photo tile in the hero that crossfades between photos with a slow zoom.
 * The first photo is server-rendered (eager, optional high fetch priority) so
 * the LCP is unchanged; the others are only added to the DOM one slide ahead.
 * The progress bar's CSS animation drives the timer, so pausing (hover, focus,
 * hidden tab, off-screen, pause button) simply pauses the animation. With
 * reduced motion there is no auto-advance and no zoom; the dots still work.
 */
export default function HeroCarousel({
  slides,
  interval = 6000,
  delay = 0,
  priority = false,
  sizes,
  kind,
  tag,
  labels,
  className = "",
}: {
  slides: HeroSlide[];
  interval?: number;
  /** Extra time on the first slide so two tiles don't change together. */
  delay?: number;
  priority?: boolean;
  sizes: string;
  kind: "portrait" | "landscape";
  /** Fixed tag in the top-left corner (location). */
  tag?: string;
  labels: Labels;
  className?: string;
}) {
  const n = slides.length;
  const [i, setI] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const [cycle, setCycle] = useState(0);
  const [rendered, setRendered] = useState<number[]>([0]);
  const [mounted, setMounted] = useState(false);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [offscreen, setOffscreen] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [reduce, setReduce] = useState(false);
  const root = useRef<HTMLElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);

  const paused = !mounted || hover || focus || hidden || offscreen || stopped;
  const auto = mounted && !reduce && n > 1;

  const go = useCallback(
    (next: number) => {
      const k = ((next % n) + n) % n;
      if (k !== i) setPrev(i);
      setI(k);
      setCycle((c) => c + 1);
      setRendered((r) => [...new Set([...r, k, (k + 1) % n])]);
    },
    [n, i],
  );

  useEffect(() => {
    setMounted(true);
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    setReduce(mq.matches);
    const onMq = () => setReduce(mq.matches);
    mq.addEventListener("change", onMq);
    const onVis = () => setHidden(document.visibilityState === "hidden");
    onVis();
    document.addEventListener("visibilitychange", onVis);
    // Load the second photo once the page is idle, well before it is shown.
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const preload = () => setRendered((r) => [...new Set([...r, 1 % n])]);
    const id = ric ? ric(preload, { timeout: 2500 }) : window.setTimeout(preload, 1500);
    const io = new IntersectionObserver(([e]) => setOffscreen(!e!.isIntersecting), { threshold: 0.15 });
    if (root.current) io.observe(root.current);
    return () => {
      mq.removeEventListener("change", onMq);
      document.removeEventListener("visibilitychange", onVis);
      if (!ric) clearTimeout(id);
      io.disconnect();
    };
  }, [n]);

  const current = slides[i]!;
  const state = (k: number) => (k === i ? "active" : k === prev ? "prev" : "idle");
  const firstRun = cycle === 0;

  return (
    <figure
      ref={root}
      className={`hc hero-photo ${className}`}
      data-kind={kind}
      data-paused={paused || !auto ? "true" : "false"}
      data-motion={reduce ? "reduce" : "full"}
      role="group"
      aria-roledescription="carousel"
      aria-label={labels.region}
      style={{ ["--hc-ms" as string]: `${interval + 1600}ms` }}
      onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setHover(false)}
      // Only keyboard focus pauses; a tap on a dot should not stop the slideshow for good.
      onFocus={(e) => (e.target as HTMLElement).matches(":focus-visible") && setFocus(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setFocus(false)}
      onPointerDown={(e) => {
        if (e.pointerType !== "mouse") touch.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        const t = touch.current;
        touch.current = null;
        if (!t) return;
        const dx = e.clientX - t.x;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - t.y)) go(i + (dx < 0 ? 1 : -1));
      }}
      onPointerCancel={() => (touch.current = null)}
    >
      {slides.map((s, k) =>
        rendered.includes(k) ? (
          <div key={s.src} className="hc-slide" data-state={state(k)} data-dir={k % 2 ? "b" : "a"} aria-hidden={k !== i}>
            <img
              src={s.src}
              srcSet={s.srcSet}
              sizes={sizes}
              alt={s.alt}
              loading={k === 0 ? "eager" : "lazy"}
              decoding={k === 0 ? "auto" : "async"}
              fetchPriority={k === 0 && priority ? "high" : undefined}
              draggable={false}
              style={s.focus ? { objectPosition: s.focus } : undefined}
            />
          </div>
        ) : null,
      )}

      {tag && (
        <span className="hero-tag absolute top-3 left-3 z-10 sm:top-4 sm:left-4">
          <svg width="14" height="14" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
            <path d="M128,64a40,40,0,1,0,40,40A40,40,0,0,0,128,64Zm0,64a24,24,0,1,1,24-24A24,24,0,0,1,128,128Zm0-112a88.1,88.1,0,0,0-88,88c0,31.4,14.51,64.68,42,96.25a254.19,254.19,0,0,0,41.45,38.3,8,8,0,0,0,9.18,0A254.19,254.19,0,0,0,174,200.25c27.45-31.57,42-64.85,42-96.25A88.1,88.1,0,0,0,128,16Zm0,206c-16.53-13-72-60.75-72-118a72,72,0,0,1,144,0C200,161.23,144.53,209,128,222Z" />
          </svg>
          {tag}
        </span>
      )}

      {kind === "portrait" && current.title && (
        <figcaption className="absolute inset-x-3 bottom-3 z-10 sm:inset-x-4 sm:bottom-4">
          <Caption key={i} slide={current} />
        </figcaption>
      )}
      {kind === "landscape" && current.label && (
        <figcaption key={i} className="hc-room absolute bottom-3 left-3 z-10 sm:bottom-4 sm:left-4">
          {current.label}
        </figcaption>
      )}

      {n > 1 && (
        <div className={`hc-controls absolute z-10 ${kind === "portrait" ? "top-3 right-3 sm:top-4 sm:right-4" : "right-3 bottom-3 sm:right-4 sm:bottom-4"}`}>
          {slides.map((s, k) => (
            <button
              key={s.src}
              type="button"
              className="hc-dot"
              aria-label={`${labels.slide} ${k + 1}/${n}${s.title ? `: ${s.title}` : s.label ? `: ${s.label}` : ""}`}
              aria-current={k === i ? "true" : undefined}
              onClick={() => go(k)}
            >
              {k === i && (
                <span
                  key={cycle}
                  className="hc-bar"
                  style={{ animationDuration: `${interval + (firstRun ? delay : 0)}ms` }}
                  data-run={auto ? "true" : "false"}
                  onAnimationEnd={() => auto && go(i + 1)}
                />
              )}
            </button>
          ))}
          {auto && (
            <button type="button" className="hc-pause" aria-label={stopped ? labels.play : labels.pause} aria-pressed={stopped} onClick={() => setStopped((v) => !v)}>
              {stopped ? (
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1l7 4-7 4z" fill="currentColor" /></svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1h2v8H2zM6 1h2v8H6z" fill="currentColor" /></svg>
              )}
            </button>
          )}
        </div>
      )}
    </figure>
  );
}

function Caption({ slide }: { slide: HeroSlide }) {
  const body = (
    <>
      <span className="grid size-11 shrink-0 place-items-center rounded-full bg-ember text-white">
        {slide.href ? (
          <svg width="20" height="20" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
            <path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" />
          </svg>
        ) : (
          <svg width="20" height="20" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
            <path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" />
          </svg>
        )}
      </span>
      <span className="min-w-0 text-left">
        <span className="block truncate font-semibold text-ink">{slide.title}</span>
        {slide.sub && <span className="line-clamp-2 block text-sm leading-snug text-muted">{slide.sub}</span>}
      </span>
    </>
  );
  return slide.href ? (
    <a href={slide.href} className="hero-chip hc-chip">
      {body}
    </a>
  ) : (
    <span className="hero-chip hc-chip">{body}</span>
  );
}
