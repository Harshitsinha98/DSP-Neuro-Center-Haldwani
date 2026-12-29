/**
 * Take payment by QR at the counter.
 *
 * - "upi_own": the clinic's own UPI ID as a QR with the exact amount. Money
 *   goes straight to the clinic's bank; staff tap "Received" once the
 *   soundbox or bank app shows it (UTR optional).
 * - "razorpay_qr": a one-time Razorpay QR for the exact amount. The screen
 *   checks every 3 seconds and moves on by itself when the patient pays.
 */
import { CheckCircle, Spinner, X } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { renderSVG } from "uqr";
import { get, post } from "../lib/api";
import { useAsync } from "./ui";

export type QrMethod = "upi_own" | "razorpay_qr";
type Req = { id: string; method: QrMethod; amount: number; status: string; imageUrl: string | null; upiUrl: string | null };
export type PayOptions = { upiOwn: boolean; upiId: string | null; razorpayQr: boolean };

export function usePayOptions() {
  return useAsync(() => get<PayOptions>("/collect/options"), []);
}

export function UpiQr({ url, size = 220 }: { url: string; size?: number }) {
  const svg = useMemo(() => renderSVG(url, { border: 2, ecc: "M" }), [url]);
  return <div className="mx-auto rounded-2xl bg-white p-2 ring-1 ring-rule [&>svg]:h-full [&>svg]:w-full" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: svg }} aria-label="UPI QR code" role="img" />;
}

const rupee = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/**
 * Makes the QR when shown, and cancels it if closed before payment. Calls
 * `onPaid(collectId)` once the money is in; the parent then saves the bill.
 */
export function QrCollect({ purpose, refId, amount, method, note, upiId, onPaid, onCancel }: { purpose: "visit" | "pharmacy"; refId?: string; amount: number; method: QrMethod; note: string; upiId?: string | null; onPaid: (collectId: string) => void; onCancel: () => void }) {
  const [req, setReq] = useState<Req | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [utr, setUtr] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const done = useRef(false);
  const paidCb = useRef(onPaid);
  paidCb.current = onPaid;

  useEffect(() => {
    let live = true;
    let made: Req | null = null;
    setReq(null);
    setErr(null);
    post<Req>("/collect", { purpose, refId, amount, method, note: note.slice(0, 60) })
      .then((r) => {
        made = r;
        if (live) setReq(r);
        else post(`/collect/${r.id}/cancel`).catch(() => {});
      })
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
      // Closed or the amount changed before paying: close the old QR.
      if (made && !done.current) post(`/collect/${made.id}/cancel`).catch(() => {});
    };
  }, [purpose, refId, amount, method, note, attempt]);

  // Razorpay: check every 3 seconds; stop after 20 minutes (the QR closes then).
  useEffect(() => {
    if (!req || req.method !== "razorpay_qr") return;
    const started = Date.now();
    const t = setInterval(async () => {
      if (Date.now() - started > 20 * 60_000) {
        clearInterval(t);
        setErr("The QR expired. Make a new one.");
        return;
      }
      try {
        const r = await get<Req>(`/collect/${req.id}`);
        if (r.status === "paid") {
          clearInterval(t);
          done.current = true;
          paidCb.current(req.id);
        } else if (r.status !== "open") {
          clearInterval(t);
          setErr(`This QR is ${r.status}. Make a new one.`);
        }
      } catch {
        /* keep trying */
      }
    }, 3000);
    return () => clearInterval(t);
  }, [req]);

  async function received() {
    if (!req) return;
    setBusy(true);
    try {
      await post(`/collect/${req.id}/confirm`, { utr: utr.trim() || undefined });
      done.current = true;
      onPaid(req.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-3xl bg-paper-2 p-4 text-center">
      <div className="flex items-start justify-between gap-2 text-left">
        <div>
          <p className="text-sm font-semibold">{method === "upi_own" ? "Scan with any UPI app" : "Razorpay QR · scan with any UPI app"}</p>
          <p className="num display text-3xl">{rupee(amount)}</p>
          {method === "upi_own" && upiId && <p className="text-xs text-muted">Paying to {upiId}</p>}
        </div>
        <button type="button" className="grid size-9 place-items-center rounded-full text-muted hover:bg-rule" onClick={onCancel} aria-label="Close QR">
          <X size={18} />
        </button>
      </div>
      {err ? (
        <div className="mt-3 space-y-2">
          <p className="rounded-2xl bg-ember-soft px-3 py-2 text-sm text-ember-deep">{err}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAttempt((a) => a + 1)}>
            Make a new QR
          </button>
        </div>
      ) : !req ? (
        <div className="grid h-56 place-items-center text-muted">
          <Spinner size={28} className="animate-spin" />
        </div>
      ) : req.method === "upi_own" && req.upiUrl ? (
        <>
          <div className="mt-3">
            <UpiQr url={req.upiUrl} />
          </div>
          <p className="mt-2 text-xs text-muted">The amount is filled in. Check your soundbox or bank app, then tap Received.</p>
          <div className="mt-3 flex gap-2">
            <input className="input flex-1" placeholder="UTR / last 4 digits (optional)" value={utr} onChange={(e) => setUtr(e.target.value.replace(/[^\w]/g, "").slice(0, 30))} aria-label="UTR" />
            <button type="button" className="btn btn-ember shrink-0" disabled={busy} onClick={received}>
              <CheckCircle size={18} weight="fill" /> Received
            </button>
          </div>
        </>
      ) : (
        <>
          {req.imageUrl && <img src={req.imageUrl} alt="Razorpay QR code" className="mx-auto mt-3 max-h-80 rounded-2xl bg-white" />}
          <p className="mt-2 flex items-center justify-center gap-2 text-sm text-muted">
            <Spinner size={16} className="animate-spin" /> Waiting for payment… this moves on by itself
          </p>
        </>
      )}
    </div>
  );
}
