/**
 * "Phone as scanner" for the counter computer: opens a pairing, shows a QR
 * (and a 6-digit code) for the phone, then picks up every code the phone
 * sends (GET /api/barcodes/relay/:id?after=<seq>, once a second while this tab
 * is visible) and hands them to `onCode` in the order they were scanned.
 * The pairing ends on Disconnect, when the screen unmounts or the tab closes.
 */
import { DeviceMobile, X } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { renderSVG } from "uqr";
import { ApiError, del, get, post } from "../lib/api";
import { Sheet, useToast } from "./ui";

type Pair = { id: string; shortCode: string; expiresAt: string };
type Relay = { codes: { seq: number; code: string }[]; phoneSeenAt: string | null };

const POLL_MS = 1000;

function endPairing(id: string) {
  // keepalive: still sent when the tab is closing.
  fetch(`/api/barcodes/pairs/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "same-origin", keepalive: true, headers: { "X-Requested-With": "dsp-portal" } }).catch(() => {});
}

/** `label` names this computer on the phone ("Connected to Pharmacy counter"). */
export function PhoneScannerButton({ onCode, label }: { onCode: (raw: string) => void; label?: string }) {
  const toast = useToast();
  const [pair, setPair] = useState<Pair | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [scans, setScans] = useState(0);
  const [trouble, setTrouble] = useState(false);
  const cb = useRef(onCode);
  cb.current = onCode;
  const seq = useRef(0);

  const start = async () => {
    if (pair) {
      setOpen(true);
      return;
    }
    setBusy(true);
    try {
      const p = await post<Pair>("/barcodes/pairs", { label: (label || document.title).slice(0, 60) || undefined });
      seq.current = 0;
      setScans(0);
      setConnected(false);
      setPair(p);
      setOpen(true);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not start", "error");
    } finally {
      setBusy(false);
    }
  };

  const stop = (quiet = false) => {
    if (pair) del(`/barcodes/pairs/${encodeURIComponent(pair.id)}`).catch(() => {});
    setPair(null);
    setOpen(false);
    setConnected(false);
    setTrouble(false);
    if (!quiet) toast("Phone disconnected", "info");
  };

  // Poll for scans while paired and the tab is visible.
  useEffect(() => {
    if (!pair) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let fails = 0;
    const poll = async () => {
      clearTimeout(timer);
      if (!live || inFlight) return;
      if (document.hidden) return; // resumes on visibilitychange
      inFlight = true;
      try {
        const r = await get<Relay>(`/barcodes/relay/${encodeURIComponent(pair.id)}?after=${seq.current}`);
        if (!live) return;
        fails = 0;
        setTrouble(false);
        if (r.phoneSeenAt) setConnected(true);
        for (const c of r.codes) {
          if (c.seq <= seq.current) continue;
          seq.current = c.seq;
          setScans((n) => n + 1);
          cb.current(c.code);
        }
        // More waiting (a burst of scans): fetch the rest straight away.
        if (r.codes.length >= 100) {
          inFlight = false;
          return void poll();
        }
      } catch (e) {
        if (!live) return;
        if (e instanceof ApiError && (e.status === 410 || e.status === 404)) {
          live = false;
          setPair(null);
          setOpen(false);
          setConnected(false);
          toast(e.status === 410 ? "Phone pairing expired (12 hours). Connect again." : "Phone pairing ended.", "info");
          return;
        }
        fails++;
        if (fails >= 3) setTrouble(true);
      } finally {
        inFlight = false;
      }
      if (live) timer = setTimeout(poll, fails ? Math.min(POLL_MS * 2 ** fails, 10_000) : POLL_MS);
    };
    const onVis = () => !document.hidden && void poll();
    const onHide = () => endPairing(pair.id);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onHide);
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onHide);
    };
  }, [pair, toast]);

  // Leaving the screen ends the pairing.
  const current = useRef<Pair | null>(null);
  current.current = pair;
  useEffect(() => () => void (current.current && endPairing(current.current.id)), []);

  // Close the QR once the phone has joined.
  useEffect(() => {
    if (connected && open) {
      setOpen(false);
      toast("Phone connected. Scan on the phone.", "ok");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  return (
    <>
      {pair ? (
        <span className={`chip inline-flex items-center gap-2 ${connected ? (trouble ? "bg-amber-soft" : "bg-sage-soft") : "bg-paper-2"}`}>
          <button type="button" className="inline-flex items-center gap-1.5" onClick={() => setOpen(true)} title="Show the QR again">
            <span aria-hidden>📱</span>
            {connected ? (
              <>
                Phone connected · <span className="num">{scans}</span> {scans === 1 ? "scan" : "scans"}
                {trouble && <span className="text-ember-deep"> · reconnecting…</span>}
              </>
            ) : (
              "Waiting for phone…"
            )}
          </button>
          <button type="button" className="grid size-6 place-items-center rounded-full hover:bg-ink/10" onClick={() => stop()} aria-label="Disconnect phone" title="Disconnect">
            <X size={14} />
          </button>
        </span>
      ) : (
        <button type="button" className="btn btn-ghost btn-sm" onClick={start} disabled={busy}>
          <DeviceMobile size={18} /> Phone as scanner
        </button>
      )}
      <Sheet open={open && Boolean(pair)} onClose={() => setOpen(false)} title="Use a phone as the scanner">
        {pair && <PairQr pair={pair} connected={connected} onDisconnect={() => stop()} />}
      </Sheet>
    </>
  );
}

function PairQr({ pair, connected, onDisconnect }: { pair: Pair; connected: boolean; onDisconnect: () => void }) {
  const url = `${location.origin}/scan?pair=${encodeURIComponent(pair.id)}`;
  const svg = useMemo(() => renderSVG(url, { border: 2, ecc: "M" }), [url]);
  const code = `${pair.shortCode.slice(0, 3)} ${pair.shortCode.slice(3)}`;
  return (
    <div className="text-center">
      <div className="mx-auto size-56 rounded-2xl bg-white p-2 ring-1 ring-rule [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} role="img" aria-label="QR code for the phone" />
      <p className="mt-3 text-sm text-muted">Or open <b className="text-ink-2">{location.host}/scan</b> on the phone and type</p>
      <p className="num display mt-1 text-4xl font-semibold tracking-[0.2em]" aria-label={`Code ${pair.shortCode}`}>
        {code}
      </p>
      <ol className="mx-auto mt-4 max-w-sm list-decimal space-y-1 pl-5 text-left text-sm text-ink-2">
        <li>On the phone, log in to the portal (your account or any pharmacy account).</li>
        <li>Scan this QR with the phone camera (or Google Lens) and open the link.</li>
        <li>Point the phone at a barcode: it appears here within a second.</li>
      </ol>
      <p className="mt-3 text-xs text-faint">
        {connected ? "Phone connected." : "Waiting for the phone…"} Works for 12 hours or until you disconnect.
      </p>
      <button type="button" className="btn btn-ghost btn-sm mt-3" onClick={onDisconnect}>
        Disconnect
      </button>
    </div>
  );
}
