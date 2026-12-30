import { formatDateLong, formatTimeFor, istNow, addDays } from "@dsp/shared";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";

type Copy = { label: string; loading: string; today: string; tomorrow: string; none: string; cta: string; seatsOne: string; seatsMany: string };
type State = { kind: "loading" } | { kind: "none" } | { kind: "error" } | { kind: "slot"; date: string; start: string; available: number };

/**
 * Live "next free slot" card shown in the hero. It reads the same API the
 * booking flow uses, so what patients see here is always bookable.
 */
export default function NextSlot({ lang, copy, bookHref, className = "max-w-[22rem]" }: { lang: "hi" | "en"; copy: Copy; bookHref: string; className?: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const reduce = useReducedMotion();

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { days } = await api.days("consultation");
        for (const d of days.filter((x) => x.open && x.free > 0).slice(0, 3)) {
          const res = await api.slots("consultation", d.date);
          const slot = res.sessions.flatMap((s) => s.slots).find((s) => s.available > 0);
          if (slot) {
            if (alive) setState({ kind: "slot", date: d.date, start: slot.start, available: slot.available });
            return;
          }
        }
        if (alive) setState({ kind: "none" });
      } catch {
        if (alive) setState({ kind: "error" });
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (state.kind === "error") return null;

  const today = istNow().date;
  const dayLabel = (date: string) => (date === today ? copy.today : date === addDays(today, 1) ? copy.tomorrow : formatDateLong(date, lang));

  return (
    <div className={`w-full ${className} rounded-[1.4rem] bg-card/95 p-5 shadow-[0_30px_60px_-30px_rgba(21,23,28,0.45),0_0_0_1px_rgba(21,23,28,0.06)] backdrop-blur`}>
      <div className="flex items-center gap-2 text-[0.8rem] font-semibold text-sage">
        <span className="live-dot" aria-hidden="true" />
        {copy.label}
      </div>
      <div className="mt-3 min-h-[4.75rem]" aria-live="polite">
        <AnimatePresence mode="wait" initial={false}>
          {state.kind === "loading" && (
            <motion.p key="l" className="text-muted" exit={{ opacity: 0 }}>
              {copy.loading}
            </motion.p>
          )}
          {state.kind === "none" && (
            <motion.p key="n" className="text-ink-2" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
              {copy.none}
            </motion.p>
          )}
          {state.kind === "slot" && (
            <motion.div
              key="s"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
            >
              <p className="text-sm text-muted">{dayLabel(state.date)}</p>
              <p className="num display mt-0.5 text-[2.1rem] leading-none text-ink">{formatTimeFor(state.start, lang)}</p>
              <p className="mt-2 text-sm text-muted">
                {lang === "hi" ? "न्यूरोसर्जन परामर्श" : "Neurosurgeon consultation"} ·{" "}
                <span className="num">{state.available}</span> {state.available === 1 ? copy.seatsOne : copy.seatsMany}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {state.kind === "slot" && (
        <a
          href={`${bookHref}?service=consultation&date=${state.date}&slot=${state.start}`}
          className="btn btn-ember mt-4 w-full"
        >
          {copy.cta}
          <svg width="16" height="16" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
            <path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" />
          </svg>
        </a>
      )}
    </div>
  );
}
