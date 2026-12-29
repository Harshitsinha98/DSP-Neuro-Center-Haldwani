import { formatDateLong, formatTimeFor, monthName, weekdayName, STATUS_LABELS, type AppointmentStatus } from "@dsp/shared";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { api, friendlyError, type Booking, type DayInfo, type FriendlyError, type SessionSlots } from "../../lib/api";
import ErrorNote from "./ErrorNote";
import { clearSavedBookings } from "../../lib/saved";
import LiveQueue from "./LiveQueue";
import PayOnline from "./PayOnline";

type Lang = "hi" | "en";

const COPY = {
  hi: {
    loading: "बुकिंग खोल रहे हैं…",
    slotsError: "समय लोड नहीं हो पाया।",
    notFound: "यह बुकिंग नहीं मिली। लिंक पूरा कॉपी हुआ है या नहीं, जाँच लें, या क्लिनिक पर कॉल करें।",
    status: "स्थिति",
    unverified: "अभी WhatsApp पर कन्फर्म नहीं हुई",
    verifyCta: "WhatsApp पर कन्फर्म करें",
    reschedule: "समय बदलें",
    cancel: "बुकिंग रद्द करें",
    cancelAsk: "क्या आप सच में यह बुकिंग रद्द करना चाहते हैं?",
    yesCancel: "हाँ, रद्द करें",
    keep: "नहीं, रहने दें",
    cancelled: "आपकी बुकिंग रद्द हो गई है।",
    pick: "नया दिन और समय चुनें",
    save: "नया समय पक्का करें",
    saving: "बदल रहे हैं…",
    moved: "समय बदल दिया गया है।",
    token: "टोकन",
    id: "बुकिंग ID",
    seats: "जगह",
    close: "बंद करें",
    bookNew: "नई बुकिंग करें",
  },
  en: {
    loading: "Opening your booking…",
    slotsError: "Could not load the times.",
    notFound: "We couldn't find this booking. Check that the full link was copied, or call the clinic.",
    status: "Status",
    unverified: "Not yet confirmed on WhatsApp",
    verifyCta: "Confirm on WhatsApp",
    reschedule: "Change time",
    cancel: "Cancel booking",
    cancelAsk: "Do you really want to cancel this booking?",
    yesCancel: "Yes, cancel",
    keep: "No, keep it",
    cancelled: "Your booking has been cancelled.",
    pick: "Pick a new day and time",
    save: "Confirm new time",
    saving: "Updating…",
    moved: "Your time has been changed.",
    token: "Token",
    id: "Booking ID",
    seats: "left",
    close: "Close",
    bookNew: "Make a new booking",
  },
};

export default function ManageBooking({ lang, bookHref }: { lang: Lang; bookHref: string }) {
  const c = COPY[lang];
  const [params] = useState(() => {
    const p = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
    return { code: p.get("code") ?? "", t: p.get("t") ?? "" };
  });
  const [booking, setBooking] = useState<Booking | null>(null);
  const [verifyUrl, setVerifyUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<FriendlyError | null>(null);
  const [mode, setMode] = useState<"view" | "cancel" | "move">("view");
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<FriendlyError | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    if (!params.code || !params.t) {
      setError(c.notFound);
      return;
    }
    setLoadError(null);
    api
      .booking(params.code, params.t)
      .then((r) => {
        setBooking(r.booking);
        setVerifyUrl(r.verify?.whatsappUrl ?? null);
        clearSavedBookings();
      })
      .catch((err) => {
        const fe = friendlyError(err, lang);
        // A wrong code/token keeps the old message; network trouble gets a retry.
        if (fe.kind === "not_found") setError(c.notFound);
        else setLoadError(fe);
      });
  };
  useEffect(load, []);

  if (error) return <p className="rounded-2xl bg-card p-6 text-ink-2 ring-1 ring-rule">{error}</p>;
  if (loadError) return <ErrorNote lang={lang} error={loadError} onRetry={load} showCall />;
  if (!booking) return <p className="text-muted">{c.loading}</p>;

  const active = booking.status === "booked" || booking.status === "confirmed";
  const label = STATUS_LABELS[booking.status as AppointmentStatus]?.[lang] ?? booking.status;

  return (
    <div className="mx-auto max-w-2xl">
      <AnimatePresence>
        {notice && (
          <motion.p initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} role="status" className="mb-6 rounded-xl bg-sage-soft px-4 py-3 font-medium text-sage">
            {notice}
          </motion.p>
        )}
      </AnimatePresence>

      <div className={`rounded-[1.75rem] p-7 sm:p-9 ${active ? "bg-ink text-paper" : "bg-paper-2 text-ink"}`}>
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div>
            <p className="text-sm opacity-60">{lang === "hi" ? booking.serviceNameHi : booking.serviceNameEn}</p>
            <p className="display mt-2 text-3xl">{formatDateLong(booking.date, lang)}</p>
            <p className="num mt-1 text-xl opacity-85">{formatTimeFor(booking.slotStart, lang)}</p>
            <p className="mt-4 text-sm opacity-60">{booking.patientName}</p>
          </div>
          <div className="text-right">
            <p className="text-xs tracking-wider uppercase opacity-50">{c.token}</p>
            <p className={`num display text-5xl ${active ? "text-ember" : ""}`}>{booking.token}</p>
            <p className="mt-3 text-xs tracking-wider uppercase opacity-50">{c.id}</p>
            <p className="num font-mono tracking-[0.2em]">{booking.code}</p>
          </div>
        </div>
        <p className="mt-6 inline-flex rounded-full bg-white/10 px-3 py-1 text-sm font-semibold">
          {c.status}: {label}
        </p>
      </div>

      <PayOnline lang={lang} code={params.code} t={params.t} booking={booking} onPaid={setBooking} />

      {["booked", "confirmed", "arrived", "in_consultation"].includes(booking.status) && <LiveQueue lang={lang} code={params.code} t={params.t} />}

      {booking.status === "booked" && verifyUrl && (
        <div className="mt-5 flex flex-col gap-3 rounded-2xl bg-ember-soft p-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="font-medium text-ember-deep">{c.unverified}</p>
          <a href={verifyUrl} target="_blank" rel="noopener" className="btn btn-ember !min-h-11 text-sm">
            {c.verifyCta}
          </a>
        </div>
      )}

      {active && mode === "view" && (
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="btn btn-primary" onClick={() => setMode("move")}>
            {c.reschedule}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setMode("cancel")}>
            {c.cancel}
          </button>
        </div>
      )}

      {mode === "cancel" && (
        <div className="mt-6 rounded-2xl bg-card p-6 ring-1 ring-rule" role="alertdialog" aria-labelledby="cancel-q">
          <p id="cancel-q" className="font-medium">
            {c.cancelAsk}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busy}
              className="btn bg-ember-deep text-white"
              onClick={async () => {
                setBusy(true);
                setActionError(null);
                try {
                  const r = await api.cancel(params.code, params.t);
                  setBooking(r.booking);
                  setNotice(c.cancelled);
                  setMode("view");
                } catch (e) {
                  setActionError(friendlyError(e, lang));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {c.yesCancel}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => { setMode("view"); setActionError(null); }}>
              {c.keep}
            </button>
          </div>
          {actionError && <ErrorNote className="mt-4" lang={lang} error={actionError} />}
        </div>
      )}

      {mode === "move" && (
        <Reschedule
          lang={lang}
          serviceId={booking.serviceId}
          c={c}
          onCancel={() => setMode("view")}
          onSave={async (date, slot) => {
            const r = await api.reschedule(params.code, params.t, date, slot);
            setBooking(r.booking);
            setNotice(c.moved);
            setMode("view");
          }}
        />
      )}

      {!active && (
        <a href={bookHref} className="btn btn-primary mt-6">
          {c.bookNew}
        </a>
      )}
    </div>
  );
}

function Reschedule({ lang, serviceId, c, onCancel, onSave }: { lang: Lang; serviceId: string; c: (typeof COPY)["hi"]; onCancel: () => void; onSave: (d: string, s: string) => Promise<void> }) {
  const [days, setDays] = useState<DayInfo[] | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSlots[] | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<FriendlyError | null>(null);
  const [loadErr, setLoadErr] = useState<FriendlyError | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    setLoadErr(null);
    api
      .days(serviceId)
      .then((r) => {
        setDays(r.days);
        setDate((cur) => cur ?? r.days.find((d) => d.open && d.free > 0)?.date ?? null);
      })
      .catch((e) => setLoadErr(friendlyError(e, lang)));
  }, [serviceId, reload]);
  useEffect(() => {
    if (!date) return;
    setSessions(null);
    setSlot(null);
    api
      .slots(serviceId, date)
      .then((r) => setSessions(r.sessions))
      .catch((e) => setLoadErr(friendlyError(e, lang)));
  }, [date, serviceId, reload]);

  return (
    <div className="mt-6 rounded-2xl bg-card p-6 ring-1 ring-rule">
      <p className="display text-2xl">{c.pick}</p>
      {loadErr && <ErrorNote className="mt-4" lang={lang} error={{ ...loadErr, message: `${c.slotsError} ${loadErr.message}` }} onRetry={() => setReload((n) => n + 1)} />}
      <div className="-mx-1 mt-5 flex gap-2 overflow-x-auto px-1 pb-2">
        {days?.map((d) => {
          const ok = d.open && d.free > 0;
          const [, m, dd] = d.date.split("-").map(Number);
          return (
            <button
              key={d.date}
              type="button"
              disabled={!ok}
              onClick={() => setDate(d.date)}
              aria-pressed={d.date === date}
              className={`flex w-16 shrink-0 flex-col items-center rounded-xl py-2 text-sm ${d.date === date ? "bg-ink text-paper" : ok ? "ring-1 ring-rule hover:ring-ink" : "text-faint ring-1 ring-rule"}`}
            >
              <span className="text-[0.65rem] uppercase opacity-70">{weekdayName(d.date, lang, true)}</span>
              <span className="num display text-xl">{dd}</span>
              <span className="text-[0.65rem] opacity-70">{monthName(m!, lang, true)}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-5 grid grid-cols-3 gap-2 sm:grid-cols-5">
        {sessions
          ?.flatMap((s) => s.slots)
          .filter((x) => x.available > 0)
          .map((x) => (
            <button
              key={x.start}
              type="button"
              onClick={() => setSlot(x.start)}
              aria-pressed={slot === x.start}
              className={`h-12 rounded-xl text-sm font-semibold ${slot === x.start ? "bg-ember text-white" : "ring-1 ring-rule hover:ring-ink"}`}
            >
              <span className="num">{formatTimeFor(x.start, "en")}</span>
            </button>
          ))}
      </div>
      {err && <ErrorNote className="mt-4" lang={lang} error={err} />}
      <div className="mt-6 flex flex-wrap gap-3">
        <button
          type="button"
          className="btn btn-ember"
          disabled={!slot || !date || busy}
          style={{ opacity: slot ? 1 : 0.4 }}
          onClick={async () => {
            if (!slot || !date) return;
            setBusy(true);
            setErr(null);
            try {
              await onSave(date, slot);
            } catch (e) {
              const fe = friendlyError(e, lang);
              setErr(fe);
              // Someone took the time meanwhile: show the fresh list.
              if (fe.kind === "slot_full") setReload((n) => n + 1);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? c.saving : c.save}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          {c.close}
        </button>
      </div>
    </div>
  );
}
