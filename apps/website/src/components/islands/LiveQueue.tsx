import { formatTimeFor } from "@dsp/shared";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";

type Q =
  | { today: false }
  | { today: true; state: "waiting"; arrived: boolean; ahead: number; etaMin: number; expectedAt: string; nowServing: string[] }
  | { today: true; state: "your_turn" | "after_doctor" | "closed"; nowServing: string[] };

const COPY = {
  hi: {
    live: "आज की लाइन · लाइव",
    serving: "अभी डॉक्टर के पास",
    ahead: "आपसे पहले",
    patients: "मरीज़",
    eta: "आपका अनुमानित समय",
    next: "आप अगले हैं",
    yourTurn: "आपकी बारी है! कृपया डॉक्टर के केबिन में जाएँ।",
    after: "डॉक्टर से मिल चुके हैं। आगे की जाँच या फ़ार्मेसी के लिए रिसेप्शन की बात मानें।",
    notArrived: "क्लिनिक पहुँचकर रिसेप्शन पर अपना टोकन बताएँ।",
    note: "समय अनुमान है और लाइन के हिसाब से बदल सकता है।",
    nobody: "कोई नहीं",
  },
  en: {
    live: "Today's queue · live",
    serving: "With the doctor now",
    ahead: "Ahead of you",
    patients: "patients",
    eta: "Your estimated time",
    next: "You are next",
    yourTurn: "It's your turn! Please go to the doctor's cabin.",
    after: "You have seen the doctor. Follow reception for tests or the pharmacy.",
    notArrived: "When you reach the clinic, tell reception your token.",
    note: "The time is an estimate and changes with the queue.",
    nobody: "Nobody",
  },
};

/** Shown on the patient's booking page on the day of the visit. Refreshes every 30 s. */
export default function LiveQueue({ lang, code, t }: { lang: "hi" | "en"; code: string; t: string }) {
  const c = COPY[lang];
  const [q, setQ] = useState<Q | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await fetch(`/api/public/bookings/${encodeURIComponent(code)}/queue?t=${encodeURIComponent(t)}`, { cache: "no-store" });
        const j = await r.json();
        if (alive && r.ok) setQ(j.queue);
      } catch {}
      timer = setTimeout(tick, document.hidden ? 60_000 : 30_000);
    };
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [code, t]);

  if (!q || !q.today || q.state === "closed") return null;
  return (
    <motion.section initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="mt-5 overflow-hidden rounded-[1.75rem] bg-card ring-1 ring-rule">
      <p className="flex items-center gap-2 border-b border-rule px-6 py-3 text-sm font-semibold text-sage">
        <span className="live-dot" aria-hidden="true" /> {c.live}
      </p>
      <div aria-live="polite" className="p-6">
        <AnimatePresence mode="wait">
          {q.state === "your_turn" ? (
            <motion.p key="turn" initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="display text-3xl text-ember">
              {c.yourTurn}
            </motion.p>
          ) : q.state === "after_doctor" ? (
            <motion.p key="after" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="text-lg text-ink-2">
              {c.after}
            </motion.p>
          ) : q.state === "waiting" ? (
            <motion.div key="wait" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
              <dl className="grid grid-cols-3 gap-3">
                <div>
                  <dt className="text-xs text-muted">{c.serving}</dt>
                  <dd className="num display mt-1 text-2xl">{q.nowServing.join(", ") || "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">{c.ahead}</dt>
                  <dd className="num display mt-1 text-2xl">
                    {q.ahead === 0 ? c.nobody : q.ahead} {q.ahead > 0 && <span className="text-base text-muted">{c.patients}</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">{c.eta}</dt>
                  <dd className="num display mt-1 text-2xl text-ember">{formatTimeFor(q.expectedAt, lang)}</dd>
                </div>
              </dl>
              {q.ahead === 0 && <p className="mt-4 font-semibold text-ember">{c.next}</p>}
              {!q.arrived && <p className="mt-4 rounded-xl bg-paper-2 px-4 py-3 text-sm text-ink-2">{c.notArrived}</p>}
              <p className="mt-3 text-xs text-faint">{c.note}</p>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </motion.section>
  );
}
