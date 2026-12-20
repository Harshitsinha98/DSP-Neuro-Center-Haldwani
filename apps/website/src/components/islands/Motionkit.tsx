import {
  animate,
  motion,
  useAnimationFrame,
  useInView,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  useVelocity,
} from "motion/react";
import { useEffect, useRef, useState } from "react";

/** Numbers that count up once they enter the viewport. */
export function Stats({ items }: { items: { n: number; suffix: string; label: string }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-12 lg:grid-cols-4">
      {items.map((s, i) => (
        <Stat key={i} {...s} delay={i * 0.12} />
      ))}
    </dl>
  );
}

function Stat({ n, suffix, label, delay }: { n: number; suffix: string; label: string; delay: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-10% 0px" });
  const reduce = useReducedMotion();
  const [value, setValue] = useState(reduce ? n : 0);
  const decimals = Number.isInteger(n) ? 0 : 1;
  useEffect(() => {
    if (!inView || reduce) return;
    const c = animate(0, n, { duration: 1.6, delay, ease: [0.22, 1, 0.36, 1], onUpdate: setValue });
    return () => c.stop();
  }, [inView, n, delay, reduce]);
  return (
    <div ref={ref} className="border-t border-white/15 pt-6">
      <dt className="sr-only">{label}</dt>
      <dd>
        <span className="num display block text-[clamp(3.2rem,7vw,5.5rem)] leading-none text-paper">
          {value.toFixed(decimals)}
          {suffix === "★" ? (
            <svg className="ml-2 inline-block size-[0.5em] -translate-y-[0.6em] text-ember" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2.5l2.9 6.2 6.8.7-5.1 4.6 1.5 6.7L12 17.3l-6.1 3.4 1.5-6.7L2.3 9.4l6.8-.7z" />
            </svg>
          ) : (
            <span className="text-ember">{suffix}</span>
          )}
        </span>
        <span className="mt-4 block max-w-[16rem] text-paper/65">{label}</span>
      </dd>
    </div>
  );
}

/** Marquee that speeds up and leans with scroll velocity. */
export function VelocityMarquee({ items, baseSpeed = 2.2 }: { items: string[]; baseSpeed?: number }) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const { scrollY } = useScroll();
  const velocity = useVelocity(scrollY);
  const smooth = useSpring(velocity, { damping: 50, stiffness: 300 });
  const factor = useTransform(smooth, [-1500, 0, 1500], [-4, 0, 4], { clamp: false });
  const skew = useTransform(smooth, [-2000, 0, 2000], [6, 0, -6]);
  const track = useRef<HTMLDivElement>(null);
  const dir = useRef(-1);

  useAnimationFrame((_, delta) => {
    if (reduce || !track.current) return;
    const half = track.current.scrollWidth / 2;
    const f = factor.get();
    if (f < 0) dir.current = 1;
    else if (f > 0) dir.current = -1;
    let next = x.get() + dir.current * baseSpeed * (delta / 16) * (1 + Math.abs(f));
    if (next <= -half) next += half;
    if (next > 0) next -= half;
    x.set(next);
  });

  const row = [...items, ...items];
  return (
    <div className="overflow-hidden py-6" aria-hidden="true">
      <motion.div ref={track} className="flex w-max gap-12 whitespace-nowrap" style={{ x, skewX: reduce ? 0 : skew }}>
        {row.map((m, i) => (
          <span key={i} className="display flex items-center gap-12 text-[clamp(2.2rem,5vw,4.2rem)] text-ink">
            {m}
            <svg width="22" height="22" viewBox="0 0 24 24" className="shrink-0 text-ember" aria-hidden="true">
              <path fill="currentColor" d="M12 0l2.6 9.4L24 12l-9.4 2.6L12 24l-2.6-9.4L0 12l9.4-2.6z" />
            </svg>
          </span>
        ))}
      </motion.div>
    </div>
  );
}

/** Image that drifts slower than the page inside its frame. */
export function Parallax({ src, srcSet, alt, className = "", amount = 12 }: { src: string; srcSet?: string; alt: string; className?: string; amount?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "end start"] });
  const y = useTransform(scrollYProgress, [0, 1], [`-${amount}%`, `${amount}%`]);
  return (
    <div ref={ref} className={`relative overflow-hidden ${className}`}>
      <motion.img src={src} srcSet={srcSet} sizes="(min-width:1024px) 40vw, 92vw" alt={alt} loading="lazy" decoding="async" className="absolute inset-x-0 -top-[15%] h-[130%] w-full object-cover" style={reduce ? undefined : { y }} />
    </div>
  );
}

/** Horizontal gallery that is pinned and scrolled by vertical scrolling on wide screens. */
export function PinnedRail({ items }: { items: { photo: string; name: string; note: string }[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [distance, setDistance] = useState(0);
  const [wide, setWide] = useState(false);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  const x = useTransform(scrollYProgress, [0, 1], [0, -distance]);

  useEffect(() => {
    const check = () => setWide(innerWidth >= 1024);
    check();
    addEventListener("resize", check);
    return () => removeEventListener("resize", check);
  }, []);
  useEffect(() => {
    if (!wide) return;
    const measure = () => trackRef.current && setDistance(Math.max(0, trackRef.current.scrollWidth - innerWidth));
    measure();
    const ro = new ResizeObserver(measure);
    if (trackRef.current) ro.observe(trackRef.current);
    addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      removeEventListener("resize", measure);
    };
  }, [wide]);

  const cards = items.map((f, i) => (
    <figure key={f.photo + i} className="group w-[78vw] max-w-[30rem] shrink-0 snap-start sm:w-[26rem] lg:w-[30vw]">
      <div className="relative aspect-[4/5] overflow-hidden rounded-[1.5rem] bg-paper-2">
        <img src={`/photos/${f.photo}-640.webp`} srcSet={`/photos/${f.photo}-640.webp 640w, /photos/${f.photo}-1200.webp 1200w`} sizes="(min-width:1024px) 30vw, 78vw" alt={f.name} loading="lazy" decoding="async" className="h-full w-full object-cover transition-transform duration-[1.2s] ease-[cubic-bezier(.22,1,.36,1)] group-hover:scale-[1.06]" />
        <span className="num absolute top-4 left-4 rounded-full bg-paper/90 px-3 py-1 text-xs font-semibold text-ink">{String(i + 1).padStart(2, "0")}</span>
      </div>
      <figcaption className="mt-4 flex items-baseline justify-between gap-4">
        <span className="text-lg font-semibold">{f.name}</span>
        <span className="text-sm text-muted">{f.note}</span>
      </figcaption>
    </figure>
  ));

  if (reduce || !wide) {
    return <div className="facility-rail flex snap-x snap-mandatory gap-4 overflow-x-auto pb-6 [scrollbar-width:none] sm:gap-6">{cards}</div>;
  }
  return (
    <div ref={ref} style={{ height: `calc(100vh + ${distance}px)` }} className="relative">
      <div className="sticky top-0 flex h-screen items-center overflow-hidden">
        <motion.div ref={trackRef} style={{ x }} className="facility-rail flex gap-6">
          {cards}
        </motion.div>
      </div>
    </div>
  );
}

/** Three steps with a line that fills as the section scrolls through. */
export function Steps({ steps }: { steps: { t: string; d: string }[] }) {
  const ref = useRef<HTMLOListElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start 0.8", "end 0.5"] });
  const scaleX = useSpring(scrollYProgress, { stiffness: 120, damping: 30 });
  return (
    <ol ref={ref} className="relative grid gap-10 sm:grid-cols-3 sm:gap-6">
      <div className="absolute top-0 right-0 left-0 hidden h-px bg-white/15 sm:block" />
      <motion.div className="absolute top-0 left-0 hidden h-px w-full origin-left bg-ember sm:block" style={{ scaleX }} />
      {steps.map((s, i) => (
        <li key={i} className="relative pt-8 sm:pt-10">
          <span className="absolute -top-[5px] left-0 hidden size-[11px] rounded-full bg-ember ring-4 ring-ink sm:block" />
          <span className="num display text-6xl text-ember/90">{String(i + 1).padStart(2, "0")}</span>
          <p className="mt-5 text-xl font-semibold text-paper">{s.t}</p>
          <p className="mt-2 text-paper/65">{s.d}</p>
        </li>
      ))}
    </ol>
  );
}

/** Pill button that leans towards the cursor. */
export function Magnetic({ href, children, className = "" }: { href: string; children: React.ReactNode; className?: string }) {
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const sx = useSpring(x, { stiffness: 250, damping: 18 });
  const sy = useSpring(y, { stiffness: 250, damping: 18 });
  const reduce = useReducedMotion();
  return (
    <motion.a
      href={href}
      className={className}
      style={reduce ? undefined : { x: sx, y: sy }}
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse") return;
        const r = e.currentTarget.getBoundingClientRect();
        x.set((e.clientX - r.left - r.width / 2) * 0.25);
        y.set((e.clientY - r.top - r.height / 2) * 0.35);
      }}
      onPointerLeave={() => {
        x.set(0);
        y.set(0);
      }}
    >
      {children}
    </motion.a>
  );
}
