/**
 * App updates. A new version is applied by itself only when nothing can be lost:
 * when the app has just been opened, when staff come back to it, or after 90 s
 * without a tap, and never while a pop-up is open or something is unsaved
 * (lib/busy.ts). Otherwise an "Update ready" prompt waits for staff to tap Reload.
 */
import { ArrowClockwise } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { registerSW } from "virtual:pwa-register";
import { isBusy, onBusyChange } from "./busy";

let ready = false;
const listeners = new Set<() => void>();
let update: ((reload?: boolean) => Promise<void>) | null = null;
let registration: ServiceWorkerRegistration | null = null;
const startedAt = Date.now();
/** Last key press, tap or click: a reload is safe only when staff are not working. */
let lastInput = Date.now();

/** Version of this build (git commit and build date), shown in the menu. */
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

/**
 * Apply a waiting update now if that can't lose anything: no pop-up open, nothing
 * unsaved, and either the app has only just opened or nobody has touched it for a while.
 */
function applyIfSafe(reason: "start" | "idle" | "visible") {
  if (!ready || !update || isBusy()) return false;
  const justOpened = Date.now() - startedAt < 20_000 && Date.now() - lastInput > 1_500;
  const idle = Date.now() - lastInput > 90_000;
  if (reason === "start" ? justOpened : reason === "visible" ? true : idle) {
    void update(true);
    return true;
  }
  return false;
}

export function startPwa() {
  for (const ev of ["keydown", "pointerdown"]) addEventListener(ev, () => (lastInput = Date.now()), { capture: true, passive: true });
  update = registerSW({
    immediate: true,
    onNeedRefresh() {
      ready = true;
      // Opening the app (or coming back to it) picks up the new version by itself.
      if (applyIfSafe("start")) return;
      listeners.forEach((fn) => fn());
    },
    onRegisteredSW(_url, reg) {
      if (!reg) return;
      registration = reg;
      const check = () => {
        if (navigator.onLine) reg.update().catch(() => {});
      };
      setInterval(check, 30 * 60_000);
      // Back to the app (phone unlocked, tab switched): check for a new version, and apply a waiting one
      // since nothing is being typed at that moment.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        if (!applyIfSafe("visible")) check();
      });
      // A counter left open all day takes the update when nobody is using it.
      setInterval(() => applyIfSafe("idle"), 60_000);
    },
  });
}

/** "Check for update" in the menu: true if a new version was found (and is being applied). */
export async function checkForUpdate(): Promise<"updated" | "latest" | "offline"> {
  if (!navigator.onLine) return "offline";
  if (ready && update) {
    await update(true);
    return "updated";
  }
  if (!registration) {
    location.reload();
    return "updated";
  }
  await registration.update().catch(() => {});
  // A new version shows up as a waiting/installing worker shortly after.
  await new Promise((r) => setTimeout(r, 2500));
  if (ready && update) {
    await update(true);
    return "updated";
  }
  return "latest";
}

export function UpdatePrompt() {
  const [need, setNeed] = useState(ready);
  const [busy, setBusy] = useState(isBusy());
  const [later, setLater] = useState(false);
  useEffect(() => {
    const fn = () => setNeed(ready);
    listeners.add(fn);
    const off = onBusyChange(() => setBusy(isBusy()));
    return () => {
      listeners.delete(fn);
      off();
    };
  }, []);
  if (!need || busy || later) return null;
  return (
    <div role="status" className="no-print fixed inset-x-3 bottom-24 z-[86] mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-ink p-3 pl-4 text-paper shadow-[0_24px_48px_-20px_rgba(0,0,0,0.7)] md:bottom-6">
      <ArrowClockwise size={20} className="shrink-0 text-ember" />
      <p className="flex-1 text-sm font-semibold">Update ready</p>
      <button type="button" className="btn h-10 bg-paper px-4 text-ink hover:bg-white" onClick={() => update?.(true)}>
        Reload
      </button>
      <button
        type="button"
        className="px-2 text-sm text-paper/60 hover:text-paper"
        onClick={() => {
          setLater(true);
          setTimeout(() => setLater(false), 30 * 60_000);
        }}
      >
        Later
      </button>
    </div>
  );
}

/** Version line with a "Check for update" button, for the side menu and the phone "More" sheet. */
export function VersionLine({ dark = false }: { dark?: boolean }) {
  const [state, setState] = useState<"idle" | "checking" | "latest" | "offline">("idle");
  return (
    <p className={`flex flex-wrap items-center gap-x-2 text-xs ${dark ? "text-paper/45" : "text-faint"}`}>
      <span className="num">Version {APP_VERSION}</span>
      <button
        type="button"
        disabled={state === "checking"}
        className={`font-semibold underline-offset-2 hover:underline ${dark ? "text-paper/70" : "text-ink-2"}`}
        onClick={async () => {
          setState("checking");
          const r = await checkForUpdate();
          setState(r === "updated" ? "checking" : r);
          if (r !== "updated") setTimeout(() => setState("idle"), 4000);
        }}
      >
        {state === "checking" ? "Checking…" : state === "latest" ? "Up to date ✓" : state === "offline" ? "No internet" : "Check for update"}
      </button>
    </p>
  );
}
