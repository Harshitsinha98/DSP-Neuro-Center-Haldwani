import { motion, useReducedMotion, useScroll, useTransform, type MotionValue } from "motion/react";
import { useRef } from "react";

export type StackItem = {
  slug: string;
  index: string;
  name: string;
  short: string;
  duration: string;
  photo: string;
  href: string;
  bookHref: string | null;
  points: string[];
};

const TONES = ["#15171c", "#1f2a26", "#2a1d17", "#1b2130", "#241f1a", "#182624", "#221a20"];

function Card({ item, i, total, progress, labels }: { item: StackItem; i: number; total: number; progress: MotionValue<number>; labels: { book: string; more: string } }) {
  // Each card shrinks a little as the cards after it slide over it.
  const start = i / total;
  const scale = useTransform(progress, [start, 1], [1, 1 - (total - i) * 0.035]);
  const dim = useTransform(progress, [start, Math.min(1, start + 1 / total)], [0, i === total - 1 ? 0 : 0.35]);
  return (
    <div className="sticky top-0 flex h-[100svh] items-center justify-center" style={{ paddingTop: `calc(5.5rem + ${i * 14}px)` }}>
      <motion.article
        style={{ scale, backgroundColor: TONES[i % TONES.length] }}
        className="relative grid h-[min(72svh,40rem)] w-full origin-top overflow-hidden rounded-[2rem] text-paper shadow-[0_-30px_80px_-40px_rgba(0,0,0,0.6)] md:grid-cols-[1.05fr_1fr]"
      >
        <div className="relative z-10 flex flex-col justify-between p-7 sm:p-10 lg:p-14">
          <div>
            <p className="num flex items-center gap-3 text-sm text-paper/55">
              <span className="rounded-full bg-white/10 px-2.5 py-1 font-semibold text-paper">{item.index}</span>
              {item.duration}
            </p>
            <h3 className="display mt-6 text-[clamp(2rem,4.2vw,3.6rem)]">{item.name}</h3>
            <p className="mt-4 max-w-md text-lg text-paper/72">{item.short}</p>
            <ul className="mt-6 hidden flex-wrap gap-2 sm:flex">
              {item.points.map((p) => (
                <li key={p} className="rounded-full border border-white/15 px-3 py-1.5 text-sm text-paper/80">
                  {p}
                </li>
              ))}
            </ul>
          </div>
          <div className="mt-8 flex flex-wrap gap-3">
            {item.bookHref && (
              <a href={item.bookHref} className="btn btn-ember">
                {labels.book}
              </a>
            )}
            <a href={item.href} className="btn border border-white/20 text-paper hover:bg-white hover:text-ink">
              {labels.more}
            </a>
          </div>
        </div>
        <div className="absolute inset-0 md:relative">
          <img src={`/photos/${item.photo}-1200.webp`} srcSet={`/photos/${item.photo}-640.webp 640w, /photos/${item.photo}-1200.webp 1200w`} sizes="(min-width:768px) 48vw, 100vw" alt="" loading="lazy" decoding="async" className="h-full w-full object-cover opacity-25 md:opacity-100" />
          <div className="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent md:from-black/25" />
        </div>
        <motion.div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-black" style={{ opacity: dim }} />
      </motion.article>
    </div>
  );
}

/** Services as full-height cards that stack on top of each other while scrolling. */
export default function ServiceStack({ items, labels }: { items: StackItem[]; labels: { book: string; more: string } }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });

  if (reduce) {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        {items.map((item, i) => (
          <a key={item.slug} href={item.href} className="block rounded-3xl p-7 text-paper" style={{ backgroundColor: TONES[i % TONES.length] }}>
            <p className="num text-sm text-paper/55">{item.index}</p>
            <p className="display mt-3 text-3xl">{item.name}</p>
            <p className="mt-2 text-paper/70">{item.short}</p>
          </a>
        ))}
      </div>
    );
  }
  return (
    <div ref={ref} className="relative">
      {items.map((item, i) => (
        <Card key={item.slug} item={item} i={i} total={items.length} progress={scrollYProgress} labels={labels} />
      ))}
    </div>
  );
}
