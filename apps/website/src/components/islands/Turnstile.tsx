/**
 * Cloudflare Turnstile (bot check) for the booking form. Rendered only when
 * PUBLIC_TURNSTILE_SITEKEY was set at build time; the widget mode (managed)
 * is chosen for the site key in the Cloudflare dashboard. Tokens are single
 * use and expire after 5 minutes, so the parent bumps `resetKey` after every
 * failed submit and we clear the token on expiry/error.
 */
import { useEffect, useRef, useState } from "react";

type Lang = "hi" | "en";

type TurnstileApi = {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export const TURNSTILE_SITEKEY: string = (import.meta.env.PUBLIC_TURNSTILE_SITEKEY ?? "").trim();

const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loader: Promise<TurnstileApi> | null = null;
function loadTurnstile() {
  loader ??= new Promise<TurnstileApi>((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile);
    const s = document.createElement("script");
    s.src = SRC;
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile missing")));
    s.onerror = () => {
      loader = null;
      s.remove();
      reject(new Error("Could not load the security check"));
    };
    document.head.appendChild(s);
  });
  return loader;
}

const COPY = {
  hi: { label: "सुरक्षा जाँच", loading: "सुरक्षा जाँच लोड हो रही है…", failed: "सुरक्षा जाँच लोड नहीं हुई। इंटरनेट जाँचें।", retry: "दोबारा लोड करें" },
  en: { label: "Security check", loading: "Loading the security check…", failed: "The security check did not load. Check your internet.", retry: "Load again" },
} as const;

export default function Turnstile({ lang, onToken, resetKey }: { lang: Lang; onToken: (token: string | null) => void; resetKey: number }) {
  const c = COPY[lang];
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const cb = useRef(onToken);
  cb.current = onToken;
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let gone = false;
    setState("loading");
    loadTurnstile()
      .then((ts) => {
        if (gone || !box.current) return;
        widget.current = ts.render(box.current, {
          sitekey: TURNSTILE_SITEKEY,
          language: lang,
          theme: "light",
          size: "flexible",
          "refresh-expired": "auto",
          callback: (token: string) => cb.current(token),
          "expired-callback": () => cb.current(null),
          "timeout-callback": () => cb.current(null),
          "error-callback": () => {
            cb.current(null);
            // Returning nothing lets Turnstile retry on its own.
          },
        });
        setState("ready");
      })
      .catch(() => !gone && setState("failed"));
    return () => {
      gone = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = null;
      cb.current(null);
    };
  }, [lang, attempt]);

  // A token is spent once the server has checked it; get a fresh one.
  useEffect(() => {
    if (resetKey === 0 || !widget.current || !window.turnstile) return;
    cb.current(null);
    window.turnstile.reset(widget.current);
  }, [resetKey]);

  return (
    <div className="sm:col-span-6" aria-label={c.label}>
      <div ref={box} className="min-h-[65px]" />
      {state === "loading" && <p className="text-xs text-muted">{c.loading}</p>}
      {state === "failed" && (
        <p className="flex flex-wrap items-center gap-3 text-sm text-ember-deep">
          {c.failed}
          <button type="button" className="font-semibold underline underline-offset-2" onClick={() => setAttempt((n) => n + 1)}>
            {c.retry}
          </button>
        </p>
      )}
    </div>
  );
}
