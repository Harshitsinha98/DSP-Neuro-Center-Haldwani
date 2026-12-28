import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { get, post } from "./api";

export type PrintJob = { id: string; prescription_id: string; created_at: string; patient_name: string; number: string | null };
export type Buzz = { id: string; message: string; created_at: string; from_name: string; appointment_id: string | null };
type Live = { rev: string; buzzes: Buzz[]; prints: PrintJob[]; myOpenTasks: number; departments: string[]; ack: (id: string) => Promise<void>; soundOn: boolean; enableSound: () => void };

const Ctx = createContext<Live>({ rev: "", buzzes: [], prints: [], myOpenTasks: 0, departments: [], ack: async () => {}, soundOn: false, enableSound: () => {} });
export const useLive = () => useContext(Ctx);

let audio: AudioContext | null = null;
function ctx() {
  audio ??= new AudioContext();
  return audio;
}

/** Two-tone bell, loud enough for a busy reception. */
export function ring() {
  try {
    const a = ctx();
    const now = a.currentTime;
    for (const [i, f] of [880, 660, 880, 660].entries()) {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = "triangle";
      o.frequency.value = f;
      o.connect(g);
      g.connect(a.destination);
      const t = now + i * 0.22;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      o.start(t);
      o.stop(t + 0.22);
    }
  } catch {}
  navigator.vibrate?.([300, 120, 300, 120, 300]);
}

export function chime() {
  try {
    const a = ctx();
    const o = a.createOscillator();
    const g = a.createGain();
    o.frequency.value = 1046;
    o.connect(g);
    g.connect(a.destination);
    g.gain.setValueAtTime(0.0001, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, a.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.5);
    o.start();
    o.stop(a.currentTime + 0.55);
  } catch {}
}

/**
 * Polls /api/live every 4 seconds (every 20 s when the tab is hidden).
 * Pages watch `rev` and refetch only when something changed.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState({ rev: "", buzzes: [] as Buzz[], prints: [] as PrintJob[], myOpenTasks: 0, departments: [] as string[] });
  const [soundOn, setSoundOn] = useState(false);
  const seen = useRef(new Set<string>());
  const prevTasks = useRef<number | null>(null);

  const enableSound = useCallback(() => {
    ctx()
      .resume()
      .then(() => setSoundOn(true))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const unlock = () => enableSound();
    addEventListener("pointerdown", unlock, { once: true });
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
    return () => removeEventListener("pointerdown", unlock);
  }, [enableSound]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let alive = true;
    const tick = async () => {
      try {
        const r = await get<typeof state>("/live");
        if (!alive) return;
        setState({ ...r, prints: r.prints ?? [] });
        const fresh = r.buzzes.filter((b) => !seen.current.has(b.id));
        fresh.forEach((b) => seen.current.add(b.id));
        if (fresh.length && document.hidden && "Notification" in window && Notification.permission === "granted") {
          new Notification("Doctor is calling", { body: fresh[0]!.message, icon: "/icon.svg", tag: "buzz", requireInteraction: true } as NotificationOptions);
        }
        if (prevTasks.current !== null && r.myOpenTasks > prevTasks.current) {
          chime();
          if (document.hidden && "Notification" in window && Notification.permission === "granted") new Notification("New task", { body: "A patient has been sent to you", icon: "/icon.svg", tag: "task" });
        }
        prevTasks.current = r.myOpenTasks;
      } catch {}
      timer = setTimeout(tick, document.hidden ? 20_000 : 4_000);
    };
    tick();
    const onVis = () => {
      if (!document.hidden) {
        clearTimeout(timer);
        tick();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // Keep ringing while a buzz is unanswered.
  useEffect(() => {
    if (!state.buzzes.length) return;
    ring();
    const id = setInterval(ring, 3500);
    return () => clearInterval(id);
  }, [state.buzzes.length]);

  const ack = async (id: string) => {
    await post(`/buzz/${id}/ack`);
    setState((s) => ({ ...s, buzzes: s.buzzes.filter((b) => b.id !== id) }));
  };

  return <Ctx.Provider value={{ ...state, ack, soundOn, enableSound }}>{children}</Ctx.Provider>;
}

/** Re-run `fn` whenever the live revision changes (and on mount). */
export function useOnLive(fn: () => void) {
  const { rev } = useLive();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    ref.current();
  }, [rev]);
}
