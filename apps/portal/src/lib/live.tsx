import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { get, post } from "./api";
import { pushState, pushSubscribe, type PushState } from "./push";

export type PrintJob = { id: string; prescription_id: string; created_at: string; patient_name: string; number: string | null };
export type Buzz = { id: string; message: string; created_at: string; from_name: string; appointment_id: string | null };
type Live = {
  rev: string;
  buzzes: Buzz[];
  prints: PrintJob[];
  myOpenTasks: number;
  departments: string[];
  ack: (id: string) => Promise<void>;
  soundOn: boolean;
  enableSound: () => void;
  /** Several polls in a row failed: what is on screen may be old. */
  offline: boolean;
  /** Notifications / web push on this device. */
  alerts: PushState | "busy";
  enableAlerts: () => Promise<PushState>;
};

const Ctx = createContext<Live>({ rev: "", buzzes: [], prints: [], myOpenTasks: 0, departments: [], ack: async () => {}, soundOn: false, enableSound: () => {}, offline: false, alerts: "off", enableAlerts: async () => "off" });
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

const FAST_PAGES = ["/desk", "/tasks", "/doctor", "/pharmacy"];

/** Minutes past midnight in India, for the quiet-hours poll. */
const istMinutes = () => {
  const d = new Date(Date.now() + 5.5 * 3600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};

/**
 * How long until the next poll. The free plan counts requests, so:
 * 4 s on the working screens while visible, 10 s on other screens,
 * 60 s when the tab is hidden, 5 min when hidden at night (21:00–07:00 IST).
 * Web push still rings phones in between.
 */
export function pollDelay(path: string, hidden: boolean, minutes = istMinutes()) {
  if (hidden) return minutes >= 21 * 60 || minutes < 7 * 60 ? 300_000 : 60_000;
  return FAST_PAGES.some((p) => path.startsWith(p)) ? 4_000 : 10_000;
}

/** Failed polls in a row before the board is shown as out of date. */
const OFFLINE_AFTER = 3;

/**
 * Polls /api/live (see pollDelay). Pages watch `rev` and refetch only when
 * something changed. After a few failed polls `offline` turns on; it turns
 * off by itself with the next good poll.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState({ rev: "", buzzes: [] as Buzz[], prints: [] as PrintJob[], myOpenTasks: 0, departments: [] as string[] });
  const [soundOn, setSoundOn] = useState(false);
  const [offline, setOffline] = useState(false);
  const [alerts, setAlerts] = useState<PushState | "busy">("off");
  const alertsRef = useRef(alerts);
  alertsRef.current = alerts;
  const seen = useRef(new Set<string>());
  const prevTasks = useRef<number | null>(null);
  const fails = useRef(0);
  const loc = useLocation();
  const path = useRef(loc.pathname);
  path.current = loc.pathname;
  const kick = useRef<() => void>(() => {});

  const enableSound = useCallback(() => {
    ctx()
      .resume()
      .then(() => setSoundOn(true))
      .catch(() => {});
  }, []);

  useEffect(() => {
    pushState()
      .then(setAlerts)
      .catch(() => {});
  }, []);

  /** "Turn on alerts": sound now, plus notifications and web push (asks permission, so only from a tap). */
  const enableAlerts = useCallback(async () => {
    enableSound();
    setAlerts("busy");
    const r = await pushSubscribe().catch(() => "off" as const);
    setAlerts(r);
    return r;
  }, [enableSound]);

  useEffect(() => {
    // Browsers only allow sound after a tap: the first tap anywhere unlocks it.
    const unlock = () => enableSound();
    addEventListener("pointerdown", unlock, { once: true });
    return () => removeEventListener("pointerdown", unlock);
  }, [enableSound]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let alive = true;
    const notify = (title: string, opts: NotificationOptions) => {
      // With web push on, the service worker shows it; don't show it twice.
      if (!document.hidden || alertsRef.current === "on" || !("Notification" in window) || Notification.permission !== "granted") return;
      try {
        new Notification(title, { icon: "/icon.svg", ...opts });
      } catch {}
    };
    const tick = async () => {
      clearTimeout(timer);
      try {
        const r = await get<typeof state>("/live");
        if (!alive) return;
        fails.current = 0;
        setOffline(false);
        setState({ ...r, prints: r.prints ?? [] });
        const fresh = r.buzzes.filter((b) => !seen.current.has(b.id));
        fresh.forEach((b) => seen.current.add(b.id));
        if (fresh.length) notify("Doctor is calling", { body: fresh[0]!.message, tag: "buzz", requireInteraction: true });
        if (prevTasks.current !== null && r.myOpenTasks > prevTasks.current) {
          chime();
          notify("New task", { body: "A patient has been sent to you", tag: "task" });
        }
        prevTasks.current = r.myOpenTasks;
      } catch {
        if (!alive) return;
        fails.current++;
        if (fails.current >= OFFLINE_AFTER) setOffline(true);
      }
      if (!alive) return;
      // Retry sooner while the connection is down, so the banner clears quickly.
      const wait = pollDelay(path.current, document.hidden);
      timer = setTimeout(tick, fails.current && !document.hidden ? Math.min(wait, 5_000) : wait);
    };
    kick.current = tick;
    tick();
    const onVis = () => {
      if (!document.hidden) tick();
    };
    const onOnline = () => tick();
    document.addEventListener("visibilitychange", onVis);
    addEventListener("online", onOnline);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
      removeEventListener("online", onOnline);
    };
  }, []);

  // Moving to a working screen: poll at its speed straight away.
  useEffect(() => {
    if (FAST_PAGES.some((p) => loc.pathname.startsWith(p))) kick.current();
  }, [loc.pathname]);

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

  return <Ctx.Provider value={{ ...state, ack, soundOn, enableSound, offline, alerts, enableAlerts }}>{children}</Ctx.Provider>;
}

/**
 * Keeps the screen on while this page is visible (front desk, tasks, TV), if
 * the browser supports it. The lock drops when the tab is hidden; it is taken
 * again when the page comes back.
 */
export function useWakeLock(active = true) {
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let alive = true;
    const take = async () => {
      if (document.hidden || lock) return;
      try {
        lock = await navigator.wakeLock.request("screen");
        lock.addEventListener("release", () => {
          lock = null;
        });
        if (!alive) lock.release().catch(() => {});
      } catch {
        // Battery saver or not allowed: the screen just sleeps as usual.
      }
    };
    take();
    const onVis = () => {
      if (!document.hidden) take();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVis);
      lock?.release().catch(() => {});
    };
  }, [active]);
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
