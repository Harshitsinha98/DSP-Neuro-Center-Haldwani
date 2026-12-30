import { X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useBusy } from "../lib/busy";

// ─── Toasts ────────────────────────────────────────────────────────────────

type Toast = { id: number; text: string; tone: "ok" | "error" | "info" };
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast["tone"] = "ok") => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, text, tone }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), tone === "error" ? 6000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[80] flex flex-col items-center gap-2 px-4 md:bottom-6" aria-live="polite">
        <AnimatePresence>
          {items.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ type: "spring", stiffness: 420, damping: 32 }}
              className={`pointer-events-auto max-w-md rounded-xl px-4 py-3 text-sm font-medium shadow-lg ${t.tone === "error" ? "bg-ember-deep text-white" : t.tone === "info" ? "bg-sky text-white" : "bg-ink text-paper"}`}
            >
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

// ─── Sheet / modal ─────────────────────────────────────────────────────────

const sheetStack: symbol[] = [];

export function Sheet({ open, onClose, title, children, wide = false, closable = true }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean; closable?: boolean }) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  // Keep the latest onClose without re-running the effect: callers pass a new
  // function on every render, which used to re-focus fields while typing.
  const close = useRef(onClose);
  close.current = onClose;
  // An open pop-up holds back the "update ready" reload.
  useBusy(open);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    // Pop-ups can open over pop-ups (a confirm over a sheet): Esc closes only the top one.
    const me = Symbol();
    sheetStack.push(me);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && sheetStack.at(-1) === me && close.current();
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    // Focus the first field once on open (not the close button), unless the user already clicked into one.
    const t = setTimeout(() => {
      if (panel.current?.contains(document.activeElement)) return;
      (panel.current?.querySelector<HTMLElement>("input:not([type=hidden]),select,textarea") ?? panel.current?.querySelector<HTMLElement>("button"))?.focus();
    }, 50);
    return () => {
      clearTimeout(t);
      document.removeEventListener("keydown", onKey);
      sheetStack.splice(sheetStack.indexOf(me), 1);
      if (!sheetStack.length) document.body.style.overflow = "";
      prev?.focus();
    };
  }, [open]);
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center md:items-center md:p-6">
          <motion.div className="absolute inset-0 bg-ink/45" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-labelledby={id}
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 30, opacity: 0, transition: { duration: 0.15 } }}
            transition={{ type: "spring", stiffness: 380, damping: 34 }}
            className={`relative max-h-[92dvh] w-full overflow-y-auto rounded-t-3xl bg-paper p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:rounded-3xl md:p-7 ${wide ? "md:max-w-3xl" : "md:max-w-lg"}`}
          >
            <div className="mb-5 flex items-center justify-between gap-4">
              <h2 id={id} className="text-xl font-semibold">
                {title}
              </h2>
              {closable && (
                <button type="button" onClick={onClose} className="grid size-9 place-items-center rounded-full hover:bg-paper-2" aria-label="Close">
                  <X size={18} />
                </button>
              )}
            </div>
            {children}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

// ─── Confirm / prompt dialogs (instead of window.confirm / window.prompt) ───

type ConfirmOpts = { title: string; body?: ReactNode; confirm?: string; cancel?: string; danger?: boolean };
type PromptOpts = ConfirmOpts & { label?: string; placeholder?: string; initial?: string; required?: boolean; minLength?: number; multiline?: boolean };
type Ask = { kind: "confirm"; opts: ConfirmOpts; resolve: (v: boolean) => void } | { kind: "prompt"; opts: PromptOpts; resolve: (v: string | null) => void };
type Dialogs = {
  /** true when they press the confirm button; false on cancel, Esc or tapping outside. */
  confirm: (o: ConfirmOpts) => Promise<boolean>;
  /** The trimmed text, or null when cancelled. With `required`, empty text can't be sent. */
  prompt: (o: PromptOpts) => Promise<string | null>;
};
const DialogCtx = createContext<Dialogs>({ confirm: async () => false, prompt: async () => null });
export const useDialog = () => useContext(DialogCtx);

export function DialogProvider({ children }: { children: ReactNode }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [text, setText] = useState("");
  const current = useRef<Ask | null>(null);
  current.current = ask;
  const cancelCurrent = () => {
    const a = current.current;
    if (a?.kind === "confirm") a.resolve(false);
    else if (a?.kind === "prompt") a.resolve(null);
  };
  const confirm = useCallback(
    (opts: ConfirmOpts) =>
      new Promise<boolean>((resolve) => {
        cancelCurrent();
        setAsk({ kind: "confirm", opts, resolve });
      }),
    [],
  );
  const prompt = useCallback(
    (opts: PromptOpts) =>
      new Promise<string | null>((resolve) => {
        cancelCurrent();
        setText(opts.initial ?? "");
        setAsk({ kind: "prompt", opts, resolve });
      }),
    [],
  );
  const close = () => {
    cancelCurrent();
    setAsk(null);
  };
  const o = ask?.opts;
  const min = ask?.kind === "prompt" ? (ask.opts.minLength ?? (ask.opts.required ? 1 : 0)) : 0;
  const ok = ask?.kind !== "prompt" || text.trim().length >= min;
  const submit = () => {
    if (!ask || !ok) return;
    if (ask.kind === "confirm") ask.resolve(true);
    else ask.resolve(text.trim());
    current.current = null;
    setAsk(null);
  };
  return (
    <DialogCtx.Provider value={{ confirm, prompt }}>
      {children}
      <Sheet open={Boolean(ask)} onClose={close} title={o?.title ?? ""}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {o?.body && <div className="text-sm text-ink-2">{o.body}</div>}
          {ask?.kind === "prompt" && (
            <Field label={ask.opts.label ?? (ask.opts.required ? "Reason (needed)" : "Reason (optional)")} className={o?.body ? "mt-4" : ""}>
              {ask.opts.multiline ? (
                <textarea className="input min-h-24" value={text} placeholder={ask.opts.placeholder} onChange={(e) => setText(e.target.value)} />
              ) : (
                <input className="input" value={text} placeholder={ask.opts.placeholder} onChange={(e) => setText(e.target.value)} />
              )}
            </Field>
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={close}>
              {o?.cancel ?? "Cancel"}
            </button>
            <button type="submit" className={`btn ${o?.danger ? "btn-ember" : "btn-primary"}`} disabled={!ok}>
              {o?.confirm ?? "OK"}
            </button>
          </div>
        </form>
      </Sheet>
    </DialogCtx.Provider>
  );
}

// ─── Small pieces ──────────────────────────────────────────────────────────

/** Short Hindi sub-label on a main action button: "Bill & complete · बिल". English stays first. */
export function Hi({ children }: { children: ReactNode }) {
  return (
    <span lang="hi" className="font-normal opacity-80">
      {" · "}
      {children}
    </span>
  );
}

export function Field({ label, hint, children, className = "" }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-faint">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex items-start justify-between gap-4 py-2">
      <span>
        <span className="block font-medium">{label}</span>
        {hint && <span className="mt-0.5 block text-sm text-muted">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors ${checked ? "bg-sage" : "bg-rule-strong"}`}
      >
        <motion.span layout transition={{ type: "spring", stiffness: 600, damping: 35 }} className={`absolute top-1 size-5 rounded-full bg-white shadow ${checked ? "right-1" : "left-1"}`} />
        <span className="sr-only">{label}</span>
      </button>
    </label>
  );
}

const STATUS_STYLE: Record<string, string> = {
  booked: "bg-amber-soft text-amber",
  confirmed: "bg-sky-soft text-sky",
  arrived: "bg-sage-soft text-sage",
  in_consultation: "bg-ink text-paper",
  completed: "bg-paper-2 text-muted",
  cancelled: "bg-ember-soft text-ember-deep line-through",
  no_show: "bg-ember-soft text-ember-deep",
};
const STATUS_TEXT: Record<string, string> = {
  booked: "Unconfirmed",
  confirmed: "Confirmed",
  arrived: "Arrived",
  in_consultation: "With doctor",
  completed: "Done",
  cancelled: "Cancelled",
  no_show: "No-show",
};
export function StatusBadge({ status }: { status: string }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_STYLE[status] ?? "bg-paper-2"}`}>{STATUS_TEXT[status] ?? status}</span>;
}
export const statusText = (s: string) => STATUS_TEXT[s] ?? s;

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center px-6 py-14 text-center">
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-2 max-w-sm text-sm text-muted">{children}</div>}
    </div>
  );
}

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[1.75rem] leading-tight font-semibold tracking-[-0.01em]">{title}</h1>
        {sub && <div className="mt-1 text-muted">{sub}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl bg-paper-2 ${className}`} />;
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const run = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fn());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    run();
  }, [run]);
  return { data, error, loading, reload: run, setData };
}
