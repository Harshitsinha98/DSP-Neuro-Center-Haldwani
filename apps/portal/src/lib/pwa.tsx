/**
 * App updates. A new version waits until staff choose "Reload" (never an
 * automatic reload in the middle of billing or a prescription). The prompt is
 * held back while a pop-up is open or something is unsaved (lib/busy.ts), and
 * the app checks for a new version every hour.
 */
import { ArrowClockwise } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { registerSW } from "virtual:pwa-register";
import { isBusy, onBusyChange } from "./busy";

let ready = false;
const listeners = new Set<() => void>();
let update: ((reload?: boolean) => Promise<void>) | null = null;

export function startPwa() {
  update = registerSW({
    immediate: true,
    onNeedRefresh() {
      ready = true;
      listeners.forEach((fn) => fn());
    },
    onRegisteredSW(_url, reg) {
      if (!reg) return;
      setInterval(() => {
        if (navigator.onLine) reg.update().catch(() => {});
      }, 60 * 60_000);
    },
  });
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
