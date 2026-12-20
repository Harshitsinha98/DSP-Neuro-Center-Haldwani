import { AnimatePresence, motion, useMotionValue, useReducedMotion, useSpring } from "motion/react";
import { useRef, useState } from "react";

export type ServiceItem = {
  slug: string;
  index: string;
  name: string;
  short: string;
  duration: string;
  photo: string;
  href: string;
  bookHref: string | null;
};

/**
 * Editorial service index. On desktop, hovering a row floats a photo of that
 * room next to the cursor; on touch screens each row shows a thumbnail.
 */
export default function ServiceList({ items, bookLabel, moreLabel }: { items: ServiceItem[]; bookLabel: string; moreLabel: string }) {
  const [active, setActive] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const sx = useSpring(x, { stiffness: 260, damping: 30, mass: 0.6 });
  const sy = useSpring(y, { stiffness: 260, damping: 30, mass: 0.6 });
  const current = items.find((i) => i.slug === active);

  return (
    <div
      ref={wrap}
      className="relative"
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse" || !wrap.current) return;
        const r = wrap.current.getBoundingClientRect();
        x.set(e.clientX - r.left);
        y.set(e.clientY - r.top);
      }}
      onPointerLeave={() => setActive(null)}
    >
      <ul className="border-t border-rule">
        {items.map((item) => (
          <li key={item.slug} className="group relative border-b border-rule" onPointerEnter={(e) => e.pointerType === "mouse" && setActive(item.slug)}>
            <a
              href={item.href}
              className="grid grid-cols-[auto_1fr_auto] items-center gap-x-5 gap-y-1 py-6 outline-none sm:grid-cols-[3.5rem_1fr_12rem_auto] sm:py-8"
              onFocus={() => setActive(item.slug)}
              onBlur={() => setActive(null)}
            >
              <span className="num row-span-2 self-start pt-1 text-sm text-faint sm:row-span-1 sm:self-center sm:pt-0">{item.index}</span>
              <span className="min-w-0">
                <span className="display block text-[1.6rem] text-ink transition-[color,transform] duration-500 ease-[cubic-bezier(.22,1,.36,1)] group-hover:translate-x-1.5 group-hover:text-ember sm:text-[2.15rem]">
                  {item.name}
                </span>
                <span className="mt-1.5 block max-w-xl text-[0.98rem] text-muted">{item.short}</span>
              </span>
              <span className="hidden text-sm text-muted transition-opacity duration-300 sm:block lg:group-hover:opacity-0">{item.duration}</span>
              <span className="row-span-2 grid size-11 place-items-center rounded-full ring-1 ring-rule-strong transition-all duration-500 group-hover:bg-ink group-hover:text-paper group-hover:ring-ink sm:row-span-1">
                <svg width="18" height="18" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
                  <path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" />
                </svg>
                <span className="sr-only">{moreLabel}</span>
              </span>
              <img
                src={`/photos/${item.photo}-640.webp`}
                alt=""
                loading="lazy"
                decoding="async"
                className="col-start-2 mt-4 aspect-[16/10] w-full rounded-xl object-cover sm:hidden"
              />
            </a>
            {item.bookHref && (
              <a
                href={item.bookHref}
                className="absolute top-1/2 right-20 hidden -translate-y-1/2 rounded-full bg-ember px-4 py-2 text-sm font-semibold text-white opacity-0 transition-all duration-300 group-hover:opacity-100 focus:opacity-100 lg:block"
                tabIndex={0}
              >
                {bookLabel}
              </a>
            )}
          </li>
        ))}
      </ul>

      {(
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 z-10 hidden lg:block"
          style={{ x: sx, y: sy }}
        >
          <AnimatePresence>
            {current && !reduce && (
              <motion.div
                key={current.slug}
                className="-translate-x-[110%] -translate-y-1/2 overflow-hidden rounded-2xl shadow-[0_30px_60px_-25px_rgba(0,0,0,0.45)]"
                initial={{ opacity: 0, scale: 0.85, rotate: -4 }}
                animate={{ opacity: 1, scale: 1, rotate: -2 }}
                exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.18 } }}
                transition={{ type: "spring", stiffness: 300, damping: 26 }}
              >
                <img src={`/photos/${current.photo}-640.webp`} alt="" className="h-[15rem] w-[20rem] object-cover" />
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </div>
  );
}
