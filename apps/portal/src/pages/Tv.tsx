import { formatTime12, istNow } from "@dsp/shared";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useWakeLock } from "../lib/live";

type TvData = {
  clinic: { nameEn: string; nameHi: string };
  now: { token: string; since: string | null }[];
  next: { token: string; ready: boolean }[];
  waiting: number;
  departments: { en: string; hi: string; tokens: string[] }[];
};

const HINDI_LETTERS: Record<string, string> = { O: "ओ", P: "पी", D: "डी", X: "एक्स", R: "आर", N: "एन", C: "सी", E: "ई", G: "जी", T: "टी" };

/** "OPD-07" -> "ओ पी डी 7" so Hindi voices read it naturally. */
function speakable(token: string) {
  const [code = "", num = ""] = token.split("-");
  return `${code
    .split("")
    .map((ch) => HINDI_LETTERS[ch] ?? ch)
    .join(" ")} ${Number(num)}`;
}

function bell() {
  try {
    const a = new AudioContext();
    [784, 1046].forEach((f, i) => {
      const o = a.createOscillator();
      const g = a.createGain();
      o.frequency.value = f;
      o.connect(g);
      g.connect(a.destination);
      const t = a.currentTime + i * 0.35;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      o.start(t);
      o.stop(t + 1);
    });
  } catch {}
}

function announce(token: string) {
  bell();
  if (!("speechSynthesis" in window)) return;
  const say = (text: string, lang: string) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = 0.9;
    const v = speechSynthesis.getVoices().find((x) => x.lang.toLowerCase().startsWith(lang.slice(0, 2)));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  };
  setTimeout(() => {
    say(`टोकन नंबर ${speakable(token)}, कृपया डॉक्टर के केबिन में आइए।`, "hi-IN");
    say(`Token number ${token.replace("-", " ")}, please go to the doctor's cabin.`, "en-IN");
  }, 900);
}

/** Full-screen waiting-room display. Opened on the TV with the link from Settings → TV screen. */
export default function Tv() {
  // The waiting-room TV must not go to sleep.
  useWakeLock();
  const [key] = useState(() => {
    const k = new URLSearchParams(location.search).get("k");
    if (k) localStorage.setItem("dsp:tv-key", k);
    return k ?? localStorage.getItem("dsp:tv-key") ?? "";
  });
  const [data, setData] = useState<TvData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [clock, setClock] = useState(istNow());
  const prev = useRef<string[] | null>(null);

  useEffect(() => {
    if (!key) return setError("Open this screen with the TV link from Settings → TV screen.");
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await fetch(`/api/public/tv?k=${encodeURIComponent(key)}`, { cache: "no-store" });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error ?? "Display error");
        setError(null);
        setData(j);
        const tokens = (j as TvData).now.map((n) => n.token);
        if (prev.current && started) for (const t of tokens.filter((t) => !prev.current!.includes(t))) announce(t);
        prev.current = tokens;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      timer = setTimeout(tick, 4000);
    };
    tick();
    const c = setInterval(() => setClock(istNow()), 15_000);
    return () => {
      clearTimeout(timer);
      clearInterval(c);
    };
  }, [key, started]);

  const hh = String(Math.floor(clock.minutes / 60)).padStart(2, "0");
  const mm = String(clock.minutes % 60).padStart(2, "0");
  const current = data?.now[0];

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-ink p-[3vw] text-paper select-none">
      <div className="pointer-events-none absolute -top-[20vw] -right-[10vw] size-[60vw] rounded-full bg-ember/20 blur-[8vw]" />
      <header className="relative flex items-center justify-between">
        <div className="flex items-center gap-[1.2vw]">
          <img src="/icon.svg" alt="" className="size-[4vw] rounded-[1vw]" />
          <div>
            <p className="display text-[2.4vw] leading-none">{data?.clinic.nameEn ?? "DSP Neuro Center"}</p>
            <p className="text-[1.3vw] text-paper/60">{data?.clinic.nameHi ?? "डीएसपी न्यूरो सेंटर"}</p>
          </div>
        </div>
        <p className="num display text-[3vw]">{formatTime12(`${hh}:${mm}`)}</p>
      </header>

      <main className="relative mt-[2.5vw] grid min-h-0 flex-1 grid-cols-[1.35fr_1fr] gap-[2.5vw]">
        <section className="flex flex-col justify-center rounded-[2.5vw] bg-white/[0.04] p-[3vw] ring-1 ring-white/10">
          <p className="text-[2vw] text-paper/60">अभी डॉक्टर के केबिन में · Now with the doctor</p>
          <AnimatePresence mode="popLayout">
            <motion.p
              key={current?.token ?? "none"}
              initial={{ opacity: 0, y: 60, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -60 }}
              transition={{ type: "spring", stiffness: 160, damping: 20 }}
              className={`num display mt-[1vw] leading-none ${current ? "text-[14vw] text-ember" : "text-[6vw] text-paper/40"}`}
            >
              {current?.token ?? "—"}
            </motion.p>
          </AnimatePresence>
          {data && data.now.length > 1 && <p className="num mt-[1vw] text-[2.2vw] text-paper/70">और · also {data.now.slice(1).map((n) => n.token).join(", ")}</p>}
          <p className="mt-[2vw] text-[1.6vw] text-paper/50">अपना टोकन सुनें या देखें, फिर केबिन में जाएँ।</p>
        </section>

        <section className="flex min-h-0 flex-col gap-[2vw]">
          <div className="flex min-h-0 flex-1 flex-col rounded-[2.5vw] bg-white/[0.04] p-[2.2vw] ring-1 ring-white/10">
            <p className="flex items-baseline justify-between text-[1.7vw] text-paper/60">
              <span>अगले मरीज़ · Next</span>
              <span className="num">{data?.waiting ?? 0} waiting</span>
            </p>
            <ol className="mt-[1.2vw] grid grid-cols-2 gap-[1vw]">
              <AnimatePresence initial={false}>
                {data?.next.map((n, i) => (
                  <motion.li key={n.token} layout initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -30 }} className={`num display flex items-center justify-between rounded-[1.2vw] px-[1.4vw] py-[0.9vw] text-[3vw] ${i === 0 ? "bg-paper text-ink" : "bg-white/[0.06]"}`}>
                    {n.token}
                    {n.ready && <span className="size-[0.9vw] rounded-full bg-[#3fa37c]" />}
                  </motion.li>
                ))}
              </AnimatePresence>
            </ol>
            {data && data.next.length === 0 && <p className="mt-[2vw] text-[1.8vw] text-paper/40">कोई इंतज़ार में नहीं</p>}
          </div>
          {data && data.departments.length > 0 && (
            <div className="rounded-[2.5vw] bg-white/[0.04] p-[2.2vw] ring-1 ring-white/10">
              <p className="text-[1.6vw] text-paper/60">जाँच चल रही है · In tests</p>
              <ul className="mt-[0.8vw] space-y-[0.5vw]">
                {data.departments.map((d) => (
                  <li key={d.en} className="flex items-baseline justify-between gap-[1vw] text-[1.8vw]">
                    <span>
                      {d.hi} <span className="text-paper/45">· {d.en}</span>
                    </span>
                    <span className="num font-semibold">{d.tokens.join(", ")}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </main>

      {error && <p className="relative mt-[1.5vw] rounded-[1vw] bg-ember/30 px-[1.5vw] py-[0.8vw] text-[1.4vw]">{error}</p>}

      {!started && (
        <button
          type="button"
          onClick={() => {
            setStarted(true);
            bell();
            document.documentElement.requestFullscreen?.().catch(() => {});
          }}
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-[1.5vw] bg-ink/85 backdrop-blur"
        >
          <span className="display text-[4vw]">Start display</span>
          <span className="text-[1.6vw] text-paper/60">Tap once to turn on sound and full screen</span>
        </button>
      )}
    </div>
  );
}
