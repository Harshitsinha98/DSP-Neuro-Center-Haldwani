import { formatDateLong, formatTimeFor, STATUS_LABELS, type AppointmentStatus } from "@dsp/shared";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { forgetBooking, loadSaved, localManageHref, type SavedBooking } from "../../lib/saved";

type Lang = "hi" | "en";
type Summary = { code: string; status: string; verified: boolean; serviceNameEn: string; serviceNameHi: string; date: string; slotStart: string; token: string; patientName: string; manageUrl: string };

const COPY = {
  hi: {
    saved: "इस फ़ोन पर की गई बुकिंग",
    savedNone: "इस फ़ोन से अभी कोई बुकिंग नहीं हुई है।",
    find: "अपनी बुकिंग ढूँढें",
    tabOtp: "WhatsApp कोड से लॉग-इन",
    tabId: "बुकिंग ID से",
    phone: "मोबाइल नंबर",
    sendCode: "WhatsApp पर कोड भेजें",
    sending: "भेज रहे हैं…",
    codeSent: (n: string) => `+91 ••••• ${n} पर WhatsApp कोड भेजा गया है। कोड 10 मिनट तक चलेगा।`,
    code: "6 अंकों का कोड",
    verify: "लॉग-इन करें",
    resend: "नंबर बदलें / कोड फिर भेजें",
    bookingId: "बुकिंग ID",
    bookingIdHint: "टिकट या WhatsApp मैसेज में लिखा 6 अक्षर का कोड, जैसे K7M2QX",
    open: "बुकिंग खोलें",
    otpOff: "WhatsApp लॉग-इन जल्द शुरू होगा। अभी बुकिंग ID और मोबाइल नंबर से अपनी बुकिंग देखें।",
    upcoming: "आने वाली बुकिंग",
    past: "पुरानी बुकिंग",
    none: "इस नंबर पर कोई आने वाली बुकिंग नहीं है।",
    logout: "लॉग-आउट",
    loggedIn: (n: string) => `+91 ••••• ${n} से लॉग-इन हैं`,
    remove: "हटाएँ",
    token: "टोकन",
    book: "नई बुकिंग करें",
    help: "कोई परेशानी हो तो क्लिनिक पर कॉल करें, रिसेप्शन आपका टोकन बता देगा।",
  },
  en: {
    saved: "Booked on this phone",
    savedNone: "No bookings have been made from this phone yet.",
    find: "Find your booking",
    tabOtp: "Log in with WhatsApp code",
    tabId: "With booking ID",
    phone: "Mobile number",
    sendCode: "Send code on WhatsApp",
    sending: "Sending…",
    codeSent: (n: string) => `We sent a WhatsApp code to +91 ••••• ${n}. It works for 10 minutes.`,
    code: "6 digit code",
    verify: "Log in",
    resend: "Change number / resend",
    bookingId: "Booking ID",
    bookingIdHint: "The 6 character code on your ticket or WhatsApp message, e.g. K7M2QX",
    open: "Open booking",
    otpOff: "WhatsApp login is coming soon. For now, use your booking ID and mobile number.",
    upcoming: "Upcoming",
    past: "Past",
    none: "No upcoming bookings on this number.",
    logout: "Log out",
    loggedIn: (n: string) => `Logged in as +91 ••••• ${n}`,
    remove: "Remove",
    token: "Token",
    book: "Make a new booking",
    help: "Having trouble? Call the clinic and reception will tell you your token.",
  },
};

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/public${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? "Network error"), { status: res.status });
  return data as T;
}

function TicketRow({ lang, b, onRemove, c }: { lang: Lang; b: Summary | SavedBooking; onRemove?: () => void; c: (typeof COPY)["hi"] }) {
  const isSummary = "manageUrl" in b;
  const url = isSummary ? b.manageUrl : b.url;
  const service = isSummary ? (lang === "hi" ? b.serviceNameHi : b.serviceNameEn) : lang === "hi" ? b.serviceHi : b.serviceEn;
  const slot = isSummary ? b.slotStart : b.slot;
  const status = isSummary ? b.status : null;
  return (
    <li className="group relative flex items-center gap-4 rounded-2xl bg-card p-4 ring-1 ring-rule transition-shadow hover:shadow-[0_20px_40px_-25px_rgba(0,0,0,0.35)] sm:p-5">
      <a href={localManageHref(url, lang)} className="absolute inset-0 z-0 rounded-2xl" aria-label={`${service} ${b.date}`} />
      <div className="num grid h-16 w-20 shrink-0 place-items-center rounded-xl bg-ink text-center text-paper">
        <span>
          <span className="block text-[0.6rem] tracking-wider text-paper/50 uppercase">{c.token}</span>
          <span className="block text-base font-bold text-ember">{b.token || "—"}</span>
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{service || b.code}</p>
        <p className="num text-sm text-muted">
          {formatDateLong(b.date, lang)}
          {slot ? ` · ${formatTimeFor(slot, lang)}` : ""}
        </p>
        {status && <p className="mt-1 text-xs font-semibold text-sage">{STATUS_LABELS[status as AppointmentStatus]?.[lang] ?? status}</p>}
      </div>
      {onRemove && (
        <button type="button" onClick={onRemove} className="relative z-10 rounded-full px-3 py-1.5 text-xs font-semibold text-faint hover:bg-paper-2 hover:text-ink">
          {c.remove}
        </button>
      )}
      <svg className="relative z-0 shrink-0 text-faint transition-transform group-hover:translate-x-1" width="18" height="18" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
        <path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" />
      </svg>
    </li>
  );
}

export default function MyBookings({ lang, bookHref }: { lang: Lang; bookHref: string }) {
  const c = COPY[lang];
  const [saved, setSaved] = useState<SavedBooking[]>([]);
  const [otpAvailable, setOtpAvailable] = useState<boolean | null>(null);
  const [me, setMe] = useState<{ phoneLast4: string; upcoming: Summary[]; past: Summary[] } | null>(null);
  const [tab, setTab] = useState<"otp" | "id">("id");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [bookingId, setBookingId] = useState("");
  const [stage, setStage] = useState<"phone" | "code">("phone");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMe = () =>
    call<{ phoneLast4: string; upcoming: Summary[]; past: Summary[] }>("/me/bookings")
      .then(setMe)
      .catch(() => setMe(null));

  useEffect(() => {
    setSaved(loadSaved().filter((b) => b.date >= new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)));
    loadMe();
    call<{ available: boolean }>("/otp")
      .then((r) => {
        setOtpAvailable(r.available);
        if (r.available) setTab("otp");
      })
      .catch(() => setOtpAvailable(false));
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_26rem] lg:gap-14">
      <div className="min-w-0">
        {me ? (
          <section>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-semibold text-sage">{c.loggedIn(me.phoneLast4)}</p>
              <button
                type="button"
                className="text-sm font-semibold text-muted hover:text-ink"
                onClick={async () => {
                  await call("/me/logout", {});
                  setMe(null);
                }}
              >
                {c.logout}
              </button>
            </div>
            <h2 className="display mt-6 text-3xl">{c.upcoming}</h2>
            {me.upcoming.length === 0 ? <p className="mt-4 text-muted">{c.none}</p> : <ul className="mt-5 space-y-3">{me.upcoming.map((b) => <TicketRow key={b.code} lang={lang} b={b} c={c} />)}</ul>}
            {me.past.length > 0 && (
              <>
                <h2 className="display mt-12 text-2xl text-ink-2">{c.past}</h2>
                <ul className="mt-4 space-y-3 opacity-80">{me.past.slice(0, 10).map((b) => <TicketRow key={b.code} lang={lang} b={b} c={c} />)}</ul>
              </>
            )}
          </section>
        ) : (
          <section>
            <h2 className="display text-3xl">{c.saved}</h2>
            {saved.length === 0 ? (
              <p className="mt-4 text-muted">{c.savedNone}</p>
            ) : (
              <ul className="mt-5 space-y-3">
                <AnimatePresence initial={false}>
                  {saved.map((b) => (
                    <motion.div key={b.code} layout exit={{ opacity: 0, x: -20 }}>
                      <TicketRow
                        lang={lang}
                        b={b}
                        c={c}
                        onRemove={() => {
                          forgetBooking(b.code);
                          setSaved((s) => s.filter((x) => x.code !== b.code));
                        }}
                      />
                    </motion.div>
                  ))}
                </AnimatePresence>
              </ul>
            )}
          </section>
        )}
        <a href={bookHref} className="btn btn-primary mt-10">
          {c.book}
        </a>
      </div>

      {!me && (
        <aside className="lg:sticky lg:top-28 lg:self-start">
          <div className="rounded-[1.75rem] bg-ink p-6 text-paper sm:p-8">
            <h2 className="display text-2xl">{c.find}</h2>
            {otpAvailable && (
              <div className="mt-5 grid grid-cols-2 rounded-full bg-white/10 p-1 text-sm font-semibold" role="tablist">
                {(["otp", "id"] as const).map((k) => (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setError(null); }} className="relative rounded-full py-2.5">
                    {tab === k && <motion.span layoutId="find-tab" className="absolute inset-0 rounded-full bg-paper" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                    <span className={`relative ${tab === k ? "text-ink" : "text-paper/70"}`}>{k === "otp" ? c.tabOtp : c.tabId}</span>
                  </button>
                ))}
              </div>
            )}
            {otpAvailable === false && <p className="mt-4 text-sm text-paper/60">{c.otpOff}</p>}

            <AnimatePresence mode="wait" initial={false}>
              {tab === "otp" && otpAvailable ? (
                <motion.form
                  key="otp"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  className="mt-6 space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (stage === "phone") run(async () => { await call("/otp/send", { phone }); setStage("code"); });
                    else run(async () => { await call("/otp/verify", { phone, code }); await loadMe(); });
                  }}
                >
                  {stage === "phone" ? (
                    <label className="block">
                      <span className="mb-2 block text-sm text-paper/70">{c.phone}</span>
                      <input className="input num !bg-white/5 !text-paper !shadow-[inset_0_0_0_1px_rgba(255,255,255,0.2)] focus:!shadow-[inset_0_0_0_2px_var(--color-ember)]" inputMode="numeric" autoComplete="tel-national" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d ]/g, ""))} />
                    </label>
                  ) : (
                    <>
                      <p className="text-sm text-paper/70">{c.codeSent(phone.replace(/\D/g, "").slice(-4))}</p>
                      <label className="block">
                        <span className="mb-2 block text-sm text-paper/70">{c.code}</span>
                        <input className="input num !bg-white/5 text-center !text-2xl tracking-[0.5em] !text-paper !shadow-[inset_0_0_0_1px_rgba(255,255,255,0.2)]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
                      </label>
                      <button type="button" className="text-sm text-paper/60 underline underline-offset-4" onClick={() => { setStage("phone"); setCode(""); }}>
                        {c.resend}
                      </button>
                    </>
                  )}
                  <button type="submit" disabled={busy} className="btn btn-ember w-full">
                    {busy ? c.sending : stage === "phone" ? c.sendCode : c.verify}
                  </button>
                </motion.form>
              ) : (
                <motion.form
                  key="id"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  className="mt-6 space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(async () => {
                      const r = await call<{ booking: Summary }>("/lookup", { code: bookingId, phone });
                      location.href = localManageHref(r.booking.manageUrl, lang);
                    });
                  }}
                >
                  <label className="block">
                    <span className="mb-2 block text-sm text-paper/70">{c.bookingId}</span>
                    <input className="input num font-mono !bg-white/5 uppercase tracking-[0.25em] !text-paper !shadow-[inset_0_0_0_1px_rgba(255,255,255,0.2)]" maxLength={8} value={bookingId} onChange={(e) => setBookingId(e.target.value.toUpperCase())} />
                    <span className="mt-1.5 block text-xs text-paper/50">{c.bookingIdHint}</span>
                  </label>
                  <label className="block">
                    <span className="mb-2 block text-sm text-paper/70">{c.phone}</span>
                    <input className="input num !bg-white/5 !text-paper !shadow-[inset_0_0_0_1px_rgba(255,255,255,0.2)]" inputMode="numeric" autoComplete="tel-national" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d ]/g, ""))} />
                  </label>
                  <button type="submit" disabled={busy || bookingId.length < 6} className="btn btn-ember w-full">
                    {busy ? c.sending : c.open}
                  </button>
                </motion.form>
              )}
            </AnimatePresence>
            {error && <p role="alert" className="mt-4 rounded-xl bg-ember/20 px-3 py-2.5 text-sm text-paper">{error}</p>}
            <p className="mt-6 text-xs text-paper/45">{c.help}</p>
          </div>
        </aside>
      )}
    </div>
  );
}
