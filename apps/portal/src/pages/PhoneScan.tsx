/**
 * The phone side of "Phone as scanner" (/scan?pair=<id>, or /scan and type the
 * 6-digit code shown on the computer). Every code the camera reads is sent to
 * the computer in order; a failed send is retried (offline, slow network)
 * without losing the order, and shown clearly until it goes through.
 */
import { ArrowLeft, CheckCircle, CloudSlash, Spinner, Warning } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { CameraView, TypeCode } from "../components/CameraScan";
import { ApiError, post } from "../lib/api";
import { loginPath, useAuth } from "../lib/auth";

type Joined = { id: string; shortCode: string; label: string | null; expiresAt: string };
type Item = { key: number; code: string; status: "sending" | "sent" | "failed" | "refused"; at: number; error?: string };

export default function PhoneScan() {
  const { user, loading } = useAuth();
  const [pairId, setPairId] = useState(() => new URLSearchParams(location.search).get("pair") ?? "");
  const [joined, setJoined] = useState<Joined | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [ended, setEnded] = useState<string | null>(null);

  const join = useCallback(async (body: { id?: string; shortCode?: string }) => {
    setJoining(true);
    setJoinError(null);
    try {
      const j = await post<Joined>("/barcodes/pairs/join", body);
      setJoined(j);
      setPairId(j.id);
      setEnded(null);
      // A reload keeps the pairing.
      history.replaceState(null, "", `/scan?pair=${encodeURIComponent(j.id)}`);
    } catch (e) {
      setJoinError(e instanceof Error ? e.message : String(e));
      if (body.id) {
        setPairId("");
        history.replaceState(null, "", "/scan");
      }
    } finally {
      setJoining(false);
    }
  }, []);

  useEffect(() => {
    if (user && !user.mustChangePassword && pairId && !joined) void join({ id: pairId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  if (!loading && !user) return <Navigate to={loginPath()} replace />;
  if (user?.mustChangePassword) return <Navigate to="/change-password" replace />;

  return (
    <div className="min-h-dvh bg-paper px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto max-w-lg">
        <header className="mb-3 flex items-center gap-2">
          <Link to="/" className="grid size-10 place-items-center rounded-full hover:bg-paper-2" aria-label="Back to the portal">
            <ArrowLeft size={20} />
          </Link>
          <div className="min-w-0">
            <h1 className="text-lg leading-tight font-semibold">Phone scanner</h1>
            <p className="truncate text-xs text-muted">{joined ? `Connected to ${joined.label || "the computer"} · code ${joined.shortCode}` : "Send barcodes to the counter computer"}</p>
          </div>
        </header>
        {joined && !ended ? (
          <Scanner pairId={joined.id} onEnded={setEnded} />
        ) : (
          <JoinBox busy={joining || (Boolean(pairId) && !joinError && !ended)} error={ended ?? joinError} onJoin={(shortCode) => join({ shortCode })} />
        )}
      </div>
    </div>
  );
}

function JoinBox({ busy, error, onJoin }: { busy: boolean; error: string | null; onJoin: (code: string) => void }) {
  const [code, setCode] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.length === 6) onJoin(code);
  };
  return (
    <form onSubmit={submit} className="card p-5">
      {error && (
        <p role="alert" className="mb-4 flex items-start gap-2 rounded-xl bg-ember-soft p-3 text-sm text-ember-deep">
          <Warning size={18} weight="fill" className="mt-0.5 shrink-0" /> {error}
        </p>
      )}
      <label className="label" htmlFor="pair-code">
        6-digit code on the computer screen
      </label>
      <input
        id="pair-code"
        className="input num mt-1 text-center text-3xl tracking-[0.3em]"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={7}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
        placeholder="000000"
        autoFocus
      />
      <button type="submit" className="btn btn-primary mt-4 w-full" disabled={busy || code.length !== 6}>
        {busy ? <Spinner size={18} className="animate-spin" /> : null} Connect
      </button>
      <p className="mt-3 text-xs text-muted">On the computer, tap “Phone as scanner” in the pharmacy. Scanning its QR with the phone camera opens this page already connected.</p>
    </form>
  );
}

function Scanner({ pairId, onEnded }: { pairId: string; onEnded: (msg: string) => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [online, setOnline] = useState(navigator.onLine);
  const queue = useRef<Item[]>([]);
  const sending = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const backoff = useRef(0);
  const key = useRef(0);
  const live = useRef(true);

  const update = (k: number, patch: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === k ? { ...x, ...patch } : x)));

  // Sends one at a time so the computer gets the scans in the order they were made.
  const pump = useCallback(async () => {
    if (sending.current || !live.current) return;
    sending.current = true;
    clearTimeout(retryTimer.current);
    try {
      while (queue.current.length && live.current) {
        const it = queue.current[0]!;
        try {
          await post(`/barcodes/relay/${encodeURIComponent(pairId)}`, { code: it.code });
          queue.current.shift();
          backoff.current = 0;
          update(it.key, { status: "sent", error: undefined });
        } catch (e) {
          if (e instanceof ApiError && (e.status === 404 || e.status === 410 || e.status === 403)) {
            queue.current = [];
            onEnded(e.status === 403 ? e.message : "The computer has disconnected this phone (or the pairing expired). Connect again with the new code.");
            return;
          }
          if (e instanceof ApiError && e.status === 422) {
            queue.current.shift(); // a code the server won't take; don't block the rest
            update(it.key, { status: "refused", error: e.message });
            continue;
          }
          // Offline / network / 429 / 5xx: keep it at the front and retry.
          backoff.current = Math.min(backoff.current + 1, 5);
          update(it.key, { status: "failed", error: navigator.onLine ? "Not sent yet, retrying…" : "Offline: will send when the internet is back" });
          retryTimer.current = setTimeout(() => void pump(), e instanceof ApiError && e.status === 429 ? 1100 : 1000 * 2 ** (backoff.current - 1));
          return;
        }
      }
    } finally {
      sending.current = false;
    }
  }, [pairId, onEnded]);

  useEffect(() => {
    live.current = true;
    const on = () => {
      setOnline(true);
      backoff.current = 0;
      void pump();
    };
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    // Keep the screen on while scanning (where supported).
    let lock: { release(): Promise<void> } | null = null;
    const wake = () =>
      (navigator as { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock
        ?.request("screen")
        .then((l) => (lock = l))
        .catch(() => {});
    void wake();
    const onVis = () => !document.hidden && void wake();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      live.current = false;
      clearTimeout(retryTimer.current);
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      document.removeEventListener("visibilitychange", onVis);
      void lock?.release().catch(() => {});
    };
  }, [pump]);

  const send = (raw: string) => {
    const it: Item = { key: ++key.current, code: raw, status: "sending", at: Date.now() };
    queue.current.push(it);
    setItems((xs) => [it, ...xs].slice(0, 10));
    void pump();
  };

  const latest = items[0];
  const waiting = items.filter((x) => x.status === "sending" || x.status === "failed").length;
  return (
    <div>
      <CameraView active onCode={send} continuous tall />
      <div className="mt-3">
        {latest ? (
          <div
            aria-live="polite"
            className={`rounded-2xl px-4 py-3 text-center ${latest.status === "sent" ? "bg-sage-soft text-ink" : latest.status === "failed" ? "bg-amber-soft text-ink" : latest.status === "refused" ? "bg-ember-soft text-ink" : "bg-paper-2"}`}
          >
            <p className="text-2xl font-semibold">
              {latest.status === "sent" ? (
                <>
                  <CheckCircle size={26} weight="fill" className="mr-1 inline text-sage" /> Sent
                </>
              ) : latest.status === "failed" ? (
                <>
                  <CloudSlash size={26} className="mr-1 inline" /> Not sent yet
                </>
              ) : latest.status === "refused" ? (
                <>
                  <Warning size={26} weight="fill" className="mr-1 inline text-ember-deep" /> Not sent
                </>
              ) : (
                <>
                  <Spinner size={24} className="mr-1 inline animate-spin" /> Sending
                </>
              )}
            </p>
            <p className="mt-1 truncate font-mono text-sm">{latest.code}</p>
            {latest.error && <p className="mt-1 text-xs text-muted">{latest.error}</p>}
          </div>
        ) : (
          <p className="rounded-2xl bg-paper-2 px-4 py-3 text-center text-sm text-muted">Point the camera at a barcode. Each read goes to the computer.</p>
        )}
        {!online && <p className="mt-2 rounded-xl bg-ember-soft px-3 py-2 text-center text-sm text-ember-deep">No internet on the phone. Scans are kept and sent when it is back.</p>}
        {waiting > 0 && online && <p className="mt-2 text-center text-xs text-muted">{waiting} waiting to send…</p>}
      </div>
      <div className="mt-3">
        <TypeCode onCode={send} label="Type a code instead" />
      </div>
      {items.length > 0 && (
        <section className="mt-4">
          <h2 className="mb-1 text-xs font-semibold tracking-wide text-faint uppercase">Last scans</h2>
          <ul className="card divide-y divide-rule">
            {items.map((x) => (
              <li key={x.key} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className={`size-2 shrink-0 rounded-full ${x.status === "sent" ? "bg-sage" : x.status === "failed" ? "bg-amber" : x.status === "refused" ? "bg-ember" : "bg-faint"}`} aria-hidden />
                <span className="min-w-0 flex-1 truncate font-mono">{x.code}</span>
                <span className="shrink-0 text-xs text-muted">{x.status === "sent" ? "sent" : x.status === "failed" ? "retrying" : x.status === "refused" ? "not sent" : "sending"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
