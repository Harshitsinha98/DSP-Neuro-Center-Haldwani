/**
 * "Pay the OPD fee online" card. Opens Razorpay Standard Checkout; the server
 * creates the order and checks Razorpay's signature before marking it paid.
 */
import { motion } from "motion/react";
import { useState } from "react";
import { api, friendlyError, type Booking, type FriendlyError } from "../../lib/api";
import ErrorNote from "./ErrorNote";

type Lang = "hi" | "en";

declare global {
  interface Window {
    Razorpay?: new (opts: Record<string, unknown>) => { open(): void; on(evt: string, fn: (r: any) => void): void };
  }
}

const COPY = {
  hi: {
    title: "OPD फ़ीस अभी ऑनलाइन दें",
    sub: "UPI, कार्ड या नेट बैंकिंग से। चाहें तो क्लिनिक पर भी दे सकते हैं।",
    pay: (n: number) => `₹${n} ऑनलाइन दें`,
    opening: "खुल रहा है…",
    paid: (n: number) => `₹${n} ऑनलाइन जमा हो गए`,
    paidSub: "रिसेप्शन पर दोबारा OPD फ़ीस नहीं देनी है। बुकिंग कन्फर्म है।",
    failed: "पेमेंट नहीं हुआ। दोबारा कोशिश करें या क्लिनिक पर दें।",
    checking: "पेमेंट जाँच रहे हैं…",
    pending: "पेमेंट मिल गया है, पुष्टि में कुछ मिनट लग सकते हैं। यह पेज कुछ देर बाद खोलें।",
    refund: (n: number) => `₹${n} की वापसी (refund) क्लिनिक करेगा, 5–7 दिन में आपके खाते में आएगी।`,
    secure: "Razorpay द्वारा सुरक्षित पेमेंट",
  },
  en: {
    title: "Pay the OPD fee online now",
    sub: "By UPI, card or net banking. You can also pay at the clinic.",
    pay: (n: number) => `Pay ₹${n} online`,
    opening: "Opening…",
    paid: (n: number) => `₹${n} paid online`,
    paidSub: "No OPD fee to pay again at reception. Your booking is confirmed.",
    failed: "The payment did not go through. Try again or pay at the clinic.",
    checking: "Checking the payment…",
    pending: "We received the payment; confirming can take a few minutes. Open this page again shortly.",
    refund: (n: number) => `The clinic will refund ₹${n}. It reaches your account in 5–7 days.`,
    secure: "Secure payment by Razorpay",
  },
} as const;

let sdk: Promise<void> | null = null;
function loadCheckout() {
  sdk ??= new Promise<void>((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => {
      sdk = null;
      reject(new Error("Could not load Razorpay"));
    };
    document.head.appendChild(s);
  });
  return sdk;
}

export default function PayOnline({ lang, code, t, booking, onPaid, dark = false }: { lang: Lang; code: string; t: string; booking: Booking; onPaid: (b: Booking) => void; dark?: boolean }) {
  const c = COPY[lang];
  const [state, setState] = useState<"idle" | "opening" | "checking" | "failed" | "pending">("idle");
  // Why the checkout could not open (no internet, already paid…); null for a declined payment.
  const [openError, setOpenError] = useState<FriendlyError | null>(null);
  const p = booking.payment;
  if (!p) return null;

  if (p.refundDue) {
    return <p className="mt-5 rounded-2xl bg-[#fbf0d9] px-5 py-4 font-medium text-amber">{c.refund(p.refundDue)}</p>;
  }
  if (p.paid > 0) {
    return (
      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mt-5 flex items-center gap-4 rounded-2xl bg-sage-soft p-5 text-sage">
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-sage text-white">
          <svg width="22" height="22" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
            <path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" />
          </svg>
        </span>
        <span>
          <span className="block text-lg font-semibold">{c.paid(p.paid)}</span>
          <span className="block text-sm text-ink-2">{c.paidSub}</span>
        </span>
      </motion.div>
    );
  }
  if (!p.due) return null;
  const due = p.due;

  async function pay() {
    setState("opening");
    setOpenError(null);
    try {
      const [order] = await Promise.all([api.payOrder(code, t), loadCheckout()]);
      const rzp = new window.Razorpay!({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amount,
        currency: "INR",
        name: "DSP Neuro Center",
        description: order.description,
        image: `${location.origin}/favicon.svg`,
        prefill: order.prefill,
        theme: { color: "#15171c" },
        modal: { ondismiss: () => setState("idle"), confirm_close: true },
        handler: async (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          setState("checking");
          try {
            const res = await api.payVerify(code, t, { orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature });
            onPaid(res.booking);
            setState("idle");
          } catch {
            // The webhook still confirms it; tell the patient not to pay twice.
            setState("pending");
          }
        },
      });
      rzp.on("payment.failed", () => setState("failed"));
      rzp.open();
    } catch (err) {
      setOpenError(friendlyError(err, lang));
      setState("failed");
    }
  }

  return (
    <div className={`mt-5 rounded-2xl p-5 sm:p-6 ${dark ? "bg-white/5 ring-1 ring-white/10" : "bg-card ring-1 ring-rule"}`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-lg font-semibold">{c.title}</p>
          <p className={`mt-0.5 text-sm ${dark ? "text-paper/65" : "text-muted"}`}>{c.sub}</p>
        </div>
        <button type="button" onClick={pay} disabled={state === "opening" || state === "checking" || state === "pending"} className="btn btn-ember h-13 shrink-0 px-6 text-base">
          {state === "opening" ? c.opening : state === "checking" ? c.checking : c.pay(due)}
        </button>
      </div>
      {state === "failed" && (openError ? <ErrorNote className="mt-3" lang={lang} error={openError} onRetry={pay} dark={dark} /> : <p className="mt-3 text-sm font-medium text-ember-deep">{c.failed}</p>)}
      {state === "pending" && <p className="mt-3 text-sm font-medium text-amber">{c.pending}</p>}
      <p className={`mt-3 flex items-center gap-1.5 text-xs ${dark ? "text-paper/45" : "text-faint"}`}>
        <svg width="13" height="13" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
          <path d="M208,80H176V56a48,48,0,0,0-96,0V80H48A16,16,0,0,0,32,96V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V96A16,16,0,0,0,208,80ZM96,56a32,32,0,0,1,64,0V80H96ZM208,208H48V96H208V208Z" />
        </svg>
        {c.secure}
      </p>
    </div>
  );
}
