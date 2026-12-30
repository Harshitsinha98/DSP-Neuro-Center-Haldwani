import { formatDateLong, formatTimeFor, istNow, monthName, weekdayName, normalizeIndianMobile } from "@dsp/shared";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearSavedBookings, icsFor, localManageHref } from "../../lib/saved";
import { api, friendlyError, getConfig, type Booking, type DayInfo, type FriendlyError, type PublicConfig, type PublicService, type SessionSlots } from "../../lib/api";
import ErrorNote from "./ErrorNote";
import PayOnline from "./PayOnline";
import Turnstile, { TURNSTILE_SITEKEY } from "./Turnstile";

type Lang = "hi" | "en";
const EASE = [0.22, 1, 0.36, 1] as const;

const COPY = {
  hi: {
    steps: ["सेवा", "समय", "आपकी जानकारी"],
    chooseService: "कौन-सी सेवा चाहिए?",
    chooseTime: "दिन और समय चुनें",
    details: "मरीज़ की जानकारी",
    seats: "जगह",
    full: "भरा",
    closed: "बंद",
    noSlots: "इस दिन कोई समय खाली नहीं है। दूसरा दिन चुनें।",
    name: "मरीज़ का पूरा नाम",
    phone: "मोबाइल नंबर",
    phoneHint: "इसी नंबर से आपकी बुकिंग खुलेगी। ज़रूरत हुई तो रिसेप्शन इसी पर कॉल करेगा।",
    age: "उम्र",
    gender: "लिंग",
    genders: { male: "पुरुष", female: "महिला", other: "अन्य" },
    complaint: "तकलीफ़ (ज़रूरी नहीं)",
    complaintPh: "जैसे: 2 हफ़्ते से कमर से पैर तक दर्द",
    referred: "डॉक्टर ने यह जाँच लिखी है",
    consent: "मैं सहमति देता/देती हूँ कि DSP Neuro Center (लोटस डायग्नोस्टिक और दक्ष मेडिकल स्टोर सहित) मेरी यह जानकारी बुकिंग, इलाज, बिल और क़ानूनी रिकॉर्ड के लिए सुरक्षित रखे।",
    consentRequired: "ज़रूरी",
    whatsapp: "WhatsApp पर रिमाइंडर, पर्ची और बिल भेजें",
    whatsappOptional: "अपनी मर्ज़ी से",
    whatsappWhy: "फ़ायदा: बुकिंग का मैसेज, एक दिन पहले याद दिलाना, और डॉक्टर का पर्चा, जाँच व दवा का बिल सीधे आपके फ़ोन पर। कभी भी STOP लिखकर बंद कर सकते हैं। न चुनें तो भी बुकिंग होगी।",
    privacy: "प्राइवेसी नीति",
    next: "आगे",
    back: "पीछे",
    confirm: "बुकिंग पक्की करें",
    booking: "बुक हो रहा है…",
    change: "बदलें",
    summary: "आपकी बुकिंग",
    errName: "कम से कम 2 अक्षर का नाम लिखें",
    errPhone: "10 अंकों का सही मोबाइल नंबर लिखें",
    errConsent: "आगे बढ़ने के लिए सहमति ज़रूरी है",
    errCaptcha: "सुरक्षा जाँच पूरी होने दें, फिर बुकिंग पक्की करें।",
    doneTitle: "टोकन बुक हो गया",
    doneSub: "बस एक क़दम बाकी है: WhatsApp पर कन्फर्म करें।",
    doneSubAuto: "कन्फर्मेशन और टोकन का मैसेज आपके WhatsApp पर भेज दिया गया है।",
    noMsg: "मैसेज नहीं आया? यहाँ से WhatsApp पर कन्फर्म करें",
    doneSubNoWa: "क्लिनिक से जल्द ही कॉल करके आपकी बुकिंग कन्फर्म की जाएगी।",
    doneSubNoOptIn: "आपकी बुकिंग इसी स्क्रीन पर पक्की है। WhatsApp पर मैसेज नहीं आएगा, इसलिए नीचे लिखा टोकन और बुकिंग ID लिख लें या स्क्रीनशॉट ले लें। ज़रूरत हुई तो रिसेप्शन आपको कॉल कर सकता है।",
    waCta: "WhatsApp पर कन्फर्म करें",
    waNote: "WhatsApp खुलेगा और मैसेज पहले से लिखा होगा। बस भेज दें।",
    token: "टोकन",
    id: "बुकिंग ID",
    manage: "बुकिंग देखें, बदलें या रद्द करें",
    copy: "लिंक कॉपी करें",
    copied: "कॉपी हो गया",
    saveNote: "यह लिंक संभालकर रखें। इसी से आप बाद में समय बदल सकते हैं।",
    arrive: "कृपया समय से 10 मिनट पहले पहुँचें।",
    prep: "तैयारी",
    today: "आज",
    loadError: "समय लोड नहीं हो पाया।",
    retry: "फिर कोशिश करें",
    min: "मिनट",
    another: "एक और बुकिंग",
    calendar: "कैलेंडर में जोड़ें",
    howTitle: "आपका टोकन कहाँ मिलेगा",
    how: [
      "टोकन और समय का मैसेज WhatsApp पर आ जाएगा।",
      "ऊपर “मेरी बुकिंग” में मोबाइल नंबर से लॉग-इन करके अपनी सारी बुकिंग देखें।",
      "दूसरे फ़ोन से: “मेरी बुकिंग” में बुकिंग ID और मोबाइल नंबर डालें।",
      "एक दिन पहले शाम को WhatsApp पर याद दिलाने का मैसेज आएगा।",
    ],
    howNoOptIn: [
      "ऊपर लिखा टोकन और बुकिंग ID संभालकर रखें (स्क्रीनशॉट ले लें)।",
      "“मेरी बुकिंग” में बुकिंग ID और मोबाइल नंबर डालकर कभी भी अपनी बुकिंग देखें।",
      "रिसेप्शन पर अपना नाम और टोकन बताएँ।",
      "ज़रूरत हुई तो रिसेप्शन इसी नंबर पर कॉल कर सकता है।",
    ],
  },
  en: {
    steps: ["Service", "Time", "Your details"],
    chooseService: "Which service do you need?",
    chooseTime: "Pick a day and time",
    details: "Patient details",
    seats: "left",
    full: "Full",
    closed: "Closed",
    noSlots: "No free time on this day. Please pick another day.",
    name: "Patient's full name",
    phone: "Mobile number",
    phoneHint: "Your booking is found with this number. Reception may call it if needed.",
    age: "Age",
    gender: "Gender",
    genders: { male: "Male", female: "Female", other: "Other" },
    complaint: "Problem (optional)",
    complaintPh: "e.g. pain from back to leg for 2 weeks",
    referred: "The doctor has prescribed this test",
    consent: "I agree that DSP Neuro Center (including Lotus Diagnostic and Daksh Medical Store) may keep these details for my booking, treatment, bills and the records the law requires.",
    consentRequired: "Required",
    whatsapp: "Send reminders, prescriptions and bills on WhatsApp",
    whatsappOptional: "Optional",
    whatsappWhy: "Why: booking message, a reminder the day before, and the doctor's prescription, test and medicine bills straight to your phone. Reply STOP any time to end it. You can book without it.",
    privacy: "Privacy policy",
    next: "Continue",
    back: "Back",
    confirm: "Confirm booking",
    booking: "Booking…",
    change: "Change",
    summary: "Your booking",
    errName: "Enter a name of at least 2 letters",
    errPhone: "Enter a valid 10 digit mobile number",
    errConsent: "Consent is required to continue",
    errCaptcha: "Let the security check finish, then confirm the booking.",
    doneTitle: "Your token is booked",
    doneSub: "One last step: confirm it on WhatsApp.",
    doneSubAuto: "Your confirmation and token have been sent to your WhatsApp.",
    noMsg: "No message? Confirm on WhatsApp here",
    doneSubNoWa: "The clinic will call you shortly to confirm the booking.",
    doneSubNoOptIn: "Your booking is confirmed on this screen. No WhatsApp message will come, so note down the token and booking ID below or take a screenshot. Reception may call you if needed.",
    waCta: "Confirm on WhatsApp",
    waNote: "WhatsApp opens with the message already typed. Just press send.",
    token: "Token",
    id: "Booking ID",
    manage: "View, change or cancel",
    copy: "Copy link",
    copied: "Copied",
    saveNote: "Keep this link. You can use it to change the time later.",
    arrive: "Please arrive 10 minutes early.",
    prep: "Preparation",
    today: "Today",
    loadError: "Could not load the times.",
    retry: "Try again",
    min: "min",
    another: "Make another booking",
    calendar: "Add to calendar",
    howTitle: "Where to find your token",
    how: [
      "Your token and time arrive as a WhatsApp message.",
      "Log in with your mobile number under “My booking” to see all your bookings.",
      "From another phone: enter your booking ID and mobile number in “My booking”.",
      "The evening before, you get a WhatsApp reminder.",
    ],
    howNoOptIn: [
      "Keep the token and booking ID shown above (take a screenshot).",
      "See your booking any time under “My booking” with the booking ID and mobile number.",
      "Tell reception your name and token when you arrive.",
      "Reception may call this number if needed.",
    ],
  },
};

type Form = { name: string; phone: string; age: string; gender: "" | "male" | "female" | "other"; complaint: string; referred: boolean; consent: boolean; whatsapp: boolean; website: string };
type Done = { booking: Booking; manageUrl: string; whatsappUrl: string | null; auto: boolean; optIn: boolean };

function readParams() {
  if (typeof window === "undefined") return { service: null, date: null, slot: null };
  const p = new URLSearchParams(window.location.search);
  return { service: p.get("service"), date: p.get("date"), slot: p.get("slot") };
}

export default function BookingFlow({ lang, privacyHref }: { lang: Lang; privacyHref: string }) {
  const c = COPY[lang];
  const reduce = useReducedMotion();
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [loadFailed, setLoadFailed] = useState<FriendlyError | null>(null);
  // Bumped by "Try again" so the days/slots effects run again after a failure.
  const [reload, setReload] = useState(0);
  const [step, setStep] = useState(0);
  const [service, setService] = useState<PublicService | null>(null);
  const [days, setDays] = useState<DayInfo[] | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSlots[] | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [form, setForm] = useState<Form>({ name: "", phone: "", age: "", gender: "", complaint: "", referred: false, consent: false, whatsapp: false, website: "" });
  const [errors, setErrors] = useState<Partial<Record<keyof Form | "captcha", string>>>({});
  const [formError, setFormError] = useState<FriendlyError | null>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const initial = useRef(readParams());
  const top = useRef<HTMLDivElement>(null);

  const bookable = useMemo(() => config?.services.filter((s) => s.bookableOnline) ?? [], [config]);
  const name = (s: { nameHi: string; nameEn: string }) => (lang === "hi" ? s.nameHi : s.nameEn);

  const load = useCallback(() => {
    setLoadFailed(null);
    setReload((n) => n + 1);
    getConfig()
      .then((cfg) => {
        setConfig(cfg);
        const pre = cfg.services.find((s) => s.bookableOnline && s.slug === initial.current.service);
        // Only on first load; "Try again" must not move the patient back a step.
        if (pre) {
          setService((cur) => cur ?? pre);
          setStep((st) => (st === 0 ? 1 : st));
        }
      })
      .catch((err) => setLoadFailed(friendlyError(err, lang)));
  }, [lang]);
  useEffect(load, [load]);

  // Load days whenever the service changes.
  useEffect(() => {
    if (!service) return;
    setDays(null);
    api
      .days(service.slug)
      .then(({ days }) => {
        setDays(days);
        const wanted = initial.current.date && days.find((d) => d.date === initial.current.date && d.open && d.free > 0);
        const first = days.find((d) => d.open && d.free > 0);
        setDate((wanted || first)?.date ?? null);
      })
      .catch((err) => setLoadFailed(friendlyError(err, lang)));
  }, [service, reload]);

  // Load slots for the chosen date.
  useEffect(() => {
    if (!service || !date) return;
    setSessions(null);
    api
      .slots(service.slug, date)
      .then((r) => {
        setSessions(r.sessions);
        const pre = initial.current.slot;
        if (pre && r.sessions.some((s) => s.slots.some((x) => x.start === pre && x.available > 0))) {
          setSlot(pre);
          initial.current.slot = null;
        } else setSlot(null);
      })
      .catch((err) => setLoadFailed(friendlyError(err, lang)));
  }, [service, date, reload]);

  const go = (n: number) => {
    setStep(n);
    requestAnimationFrame(() => top.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" }));
  };

  function validate(): boolean {
    const e: typeof errors = {};
    if (form.name.trim().length < 2) e.name = c.errName;
    if (!normalizeIndianMobile(form.phone)) e.phone = c.errPhone;
    if (!form.consent) e.consent = c.errConsent;
    if (TURNSTILE_SITEKEY && !captcha) e.captcha = c.errCaptcha;
    setErrors(e);
    const firstKey = Object.keys(e)[0];
    if (firstKey) document.getElementById(`f-${firstKey}`)?.focus();
    return !firstKey;
  }

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!service || !date || !slot || submitting || !validate()) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await api.book({
        service: service.slug,
        date,
        slot,
        name: form.name.trim(),
        phone: form.phone,
        age: form.age ? Number(form.age) : null,
        gender: form.gender || null,
        complaint: form.complaint.trim() || null,
        referred: form.referred,
        consent: true,
        // Separate, optional consent for WhatsApp messages (DPDP: not bundled with record keeping).
        whatsappOptIn: form.whatsapp,
        ...(TURNSTILE_SITEKEY ? { turnstileToken: captcha } : {}),
        website: form.website,
      });
      setDone({ booking: res.booking, manageUrl: res.manageUrl, whatsappUrl: res.verify?.whatsappUrl ?? null, auto: Boolean(res.autoConfirm), optIn: form.whatsapp });
      clearSavedBookings();
      go(3);
    } catch (err) {
      const fe = friendlyError(err, lang);
      setFormError(fe);
      // A Turnstile token works once; get a fresh one for the next try.
      if (TURNSTILE_SITEKEY) setCaptchaReset((n) => n + 1);
      if (fe.kind === "slot_full") {
        setSlot(null);
        setSessions(null);
        api
          .slots(service.slug, date)
          .then((r) => setSessions(r.sessions))
          .catch((e) => setLoadFailed(friendlyError(e, lang)));
        go(1);
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (loadFailed) {
    return (
      <div className="rounded-3xl bg-card p-8 ring-1 ring-rule">
        <p className="text-ink-2">{c.loadError}</p>
        <ErrorNote className="mt-4" lang={lang} error={{ ...loadFailed, retry: true }} showCall />
        <button type="button" className="btn btn-primary mt-5" onClick={load}>
          {c.retry}
        </button>
      </div>
    );
  }

  const today = istNow().date;
  const stepVariants = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -10 } };

  return (
    <div ref={top} className="scroll-mt-28 grid gap-10 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-14">
      <div className="min-w-0">
        {step < 3 && (
          <ol className="mb-10 flex items-center gap-3 text-sm" aria-label="Progress">
            {c.steps.map((label, i) => (
              <li key={label} className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={i > step || (i === 1 && !service) || (i === 2 && !slot)}
                  onClick={() => go(i)}
                  aria-current={i === step ? "step" : undefined}
                  className={`flex items-center gap-2 rounded-full py-1 pr-3 pl-1 transition-colors disabled:cursor-default ${i === step ? "text-ink" : i < step ? "text-ink-2 hover:text-ember" : "text-faint"}`}
                >
                  <span className={`num grid size-7 place-items-center rounded-full text-xs font-semibold transition-colors ${i === step ? "bg-ink text-paper" : i < step ? "bg-sage text-white" : "ring-1 ring-rule-strong"}`}>
                    {i < step ? (
                      <svg width="12" height="12" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" /></svg>
                    ) : (
                      i + 1
                    )}
                  </span>
                  <span className="hidden font-medium sm:inline">{label}</span>
                </button>
                {i < c.steps.length - 1 && <span className="h-px w-6 bg-rule-strong sm:w-10" aria-hidden="true" />}
              </li>
            ))}
          </ol>
        )}

        <AnimatePresence mode="wait" initial={false}>
          {step === 0 && (
            <motion.section key="s0" {...stepVariants} transition={{ duration: 0.45, ease: EASE }}>
              <h2 className="display text-3xl sm:text-4xl">{c.chooseService}</h2>
              <div className="mt-8 grid gap-3 sm:grid-cols-2">
                {!config &&
                  Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-28 animate-pulse rounded-2xl bg-paper-2" />)}
                {bookable.map((s) => {
                  const selected = service?.id === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setService(s);
                        setSlot(null);
                        go(1);
                      }}
                      aria-pressed={selected}
                      className={`group relative rounded-2xl p-5 text-left transition-all duration-300 ${selected ? "bg-ink text-paper" : "bg-card ring-1 ring-rule hover:-translate-y-0.5 hover:ring-ink"}`}
                    >
                      <span className="flex items-start justify-between gap-3">
                        <span className="display text-xl leading-tight">{name(s)}</span>
                        <span className={`num shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${selected ? "bg-white/10" : "bg-paper-2 text-muted"}`}>
                          {s.durationMin} {c.min}
                        </span>
                      </span>
                      <span className={`mt-2 block text-sm ${selected ? "text-paper/70" : "text-muted"}`}>{lang === "hi" ? s.summaryHi : s.summaryEn}</span>
                      {s.fee != null && <span className="num mt-3 block text-sm font-semibold">₹{s.fee}</span>}
                    </button>
                  );
                })}
              </div>
            </motion.section>
          )}

          {step === 1 && service && (
            <motion.section key="s1" {...stepVariants} transition={{ duration: 0.45, ease: EASE }}>
              <h2 className="display text-3xl sm:text-4xl">{c.chooseTime}</h2>
              <LayoutGroup id="dates">
                <div className="-mx-1 mt-8 flex snap-x gap-2 overflow-x-auto px-1 pb-3 [scrollbar-width:thin]" role="listbox" aria-label={c.chooseTime}>
                  {!days && Array.from({ length: 7 }).map((_, i) => <div key={i} className="h-[5.5rem] w-[4.5rem] shrink-0 animate-pulse rounded-2xl bg-paper-2" />)}
                  {days?.map((d) => {
                    const selectable = d.open && d.free > 0;
                    const selected = d.date === date;
                    const [, m, dd] = d.date.split("-").map(Number);
                    return (
                      <button
                        key={d.date}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={!selectable}
                        onClick={() => setDate(d.date)}
                        className={`relative flex w-[4.5rem] shrink-0 snap-start flex-col items-center rounded-2xl py-3 transition-colors ${selected ? "text-paper" : selectable ? "bg-card text-ink ring-1 ring-rule hover:ring-ink" : "bg-transparent text-faint ring-1 ring-rule"}`}
                      >
                        {selected && <motion.span layoutId="date-pill" className="absolute inset-0 rounded-2xl bg-ink" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                        <span className="relative text-[0.7rem] font-semibold tracking-wide uppercase opacity-70">{d.date === today ? c.today : weekdayName(d.date, lang, true)}</span>
                        <span className="num display relative mt-0.5 text-2xl leading-none">{dd}</span>
                        <span className="relative mt-1 text-[0.7rem] opacity-70">{monthName(m!, lang, true)}</span>
                        <span className={`relative mt-1.5 text-[0.65rem] font-semibold ${selected ? "text-paper/80" : selectable ? "text-sage" : ""}`}>
                          {!d.open ? c.closed : d.free === 0 ? c.full : <span className="num">{d.free}</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </LayoutGroup>

              {formError?.kind === "slot_full" && <ErrorNote className="mt-6" lang={lang} error={formError} />}

              <div className="mt-8 space-y-8">
                {!sessions && date && <div className="h-40 animate-pulse rounded-2xl bg-paper-2" />}
                {sessions && sessions.every((s) => s.slots.every((x) => x.available === 0)) && <p className="text-muted">{c.noSlots}</p>}
                <LayoutGroup id="slots">
                  {sessions?.map((s) => {
                    const free = s.slots.filter((x) => x.available > 0);
                    if (free.length === 0) return null;
                    return (
                      <fieldset key={s.id}>
                        <legend className="eyebrow">
                          {lang === "hi" ? s.labelHi : s.labelEn} · <span className="num normal-case">{formatTimeFor(s.start, lang)} – {formatTimeFor(s.end, lang)}</span>
                        </legend>
                        <div className="mt-3 grid grid-cols-3 gap-2 xs:grid-cols-4 sm:grid-cols-5 md:grid-cols-6">
                          {s.slots.map((x) => {
                            const selected = slot === x.start;
                            const off = x.available === 0;
                            return (
                              <button
                                key={x.start}
                                type="button"
                                disabled={off}
                                aria-pressed={selected}
                                onClick={() => setSlot(x.start)}
                                className={`relative flex h-14 flex-col items-center justify-center rounded-xl text-sm transition-colors ${selected ? "text-white" : off ? "text-faint line-through decoration-faint/50" : "bg-card text-ink ring-1 ring-rule hover:ring-ink"}`}
                              >
                                {selected && <motion.span layoutId="slot-pill" className="absolute inset-0 rounded-xl bg-ember" transition={{ type: "spring", stiffness: 480, damping: 36 }} />}
                                <span className="num relative font-semibold">{formatTimeFor(x.start, "en").replace(/ (AM|PM)/, "")}</span>
                                {!off && (
                                  <span className={`relative text-[0.65rem] ${selected ? "text-white/85" : "text-muted"}`}>
                                    <span className="num">{x.available}</span> {c.seats}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </fieldset>
                    );
                  })}
                </LayoutGroup>
              </div>

              <div className="mt-10 flex items-center justify-between gap-4">
                <button type="button" className="btn btn-ghost" onClick={() => go(0)}>
                  {c.back}
                </button>
                <button type="button" className="btn btn-primary" disabled={!slot} onClick={() => go(2)} style={{ opacity: slot ? 1 : 0.4 }}>
                  {c.next}
                </button>
              </div>
            </motion.section>
          )}

          {step === 2 && service && date && slot && (
            <motion.form key="s2" {...stepVariants} transition={{ duration: 0.45, ease: EASE }} onSubmit={submit} noValidate>
              <h2 className="display text-3xl sm:text-4xl">{c.details}</h2>
              <div className="mt-8 grid gap-5 sm:grid-cols-6">
                <Field id="f-name" label={c.name} error={errors.name} className="sm:col-span-6">
                  <input id="f-name" autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="input" aria-invalid={!!errors.name} />
                </Field>
                <Field id="f-phone" label={c.phone} hint={c.phoneHint} error={errors.phone} className="sm:col-span-6">
                  <div className="flex">
                    <span className="num inline-flex items-center rounded-l-xl bg-paper-2 px-3 text-muted ring-1 ring-rule">+91</span>
                    <input
                      id="f-phone"
                      inputMode="numeric"
                      autoComplete="tel-national"
                      maxLength={14}
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/[^\d ]/g, "") })}
                      className="input num !rounded-l-none"
                      aria-invalid={!!errors.phone}
                    />
                  </div>
                </Field>
                <Field id="f-age" label={c.age} className="sm:col-span-2">
                  <input id="f-age" inputMode="numeric" maxLength={3} value={form.age} onChange={(e) => setForm({ ...form, age: e.target.value.replace(/\D/g, "") })} className="input num" />
                </Field>
                <div className="sm:col-span-4">
                  <span className="mb-2 block text-sm font-medium text-ink-2">{c.gender}</span>
                  <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={c.gender}>
                    {(["male", "female", "other"] as const).map((g) => (
                      <button
                        key={g}
                        type="button"
                        role="radio"
                        aria-checked={form.gender === g}
                        onClick={() => setForm({ ...form, gender: g })}
                        className={`h-12 rounded-xl text-sm font-medium transition-colors ${form.gender === g ? "bg-ink text-paper" : "bg-card ring-1 ring-rule hover:ring-ink"}`}
                      >
                        {c.genders[g]}
                      </button>
                    ))}
                  </div>
                </div>
                <Field id="f-complaint" label={c.complaint} className="sm:col-span-6">
                  <textarea id="f-complaint" rows={3} maxLength={500} placeholder={c.complaintPh} value={form.complaint} onChange={(e) => setForm({ ...form, complaint: e.target.value })} className="input !h-auto py-3" />
                </Field>
                {service.category === "diagnostics" && (
                  <label className="flex items-center gap-3 sm:col-span-6">
                    <input type="checkbox" checked={form.referred} onChange={(e) => setForm({ ...form, referred: e.target.checked })} className="size-5 accent-[var(--color-ink)]" />
                    <span className="text-ink-2">{c.referred}</span>
                  </label>
                )}
                {/* Honeypot: hidden from people, filled by bots. */}
                <input type="text" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
                <div className="sm:col-span-6">
                  <label className="flex items-start gap-3 rounded-2xl bg-paper-2 p-4">
                    <input id="f-consent" type="checkbox" checked={form.consent} onChange={(e) => setForm({ ...form, consent: e.target.checked })} className="mt-1 size-5 shrink-0 accent-[var(--color-ink)]" aria-invalid={!!errors.consent} aria-required="true" />
                    <span className="text-sm text-ink-2">
                      <span className="mr-1.5 inline-block rounded-full bg-ink px-2 py-0.5 text-[0.7rem] font-semibold text-paper">{c.consentRequired}</span>
                      {c.consent}{" "}
                      <a href={privacyHref} target="_blank" className="font-semibold underline underline-offset-2">
                        {c.privacy}
                      </a>
                    </span>
                  </label>
                  {errors.consent && <p className="mt-2 text-sm text-ember-deep">{errors.consent}</p>}
                  {/* Optional and unticked by default: WhatsApp consent must be a separate, free choice. */}
                  <label className="mt-3 flex items-start gap-3 rounded-2xl p-4 ring-1 ring-rule">
                    <input id="f-whatsapp" type="checkbox" checked={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.checked })} className="mt-1 size-5 shrink-0 accent-[var(--color-sage)]" aria-describedby="f-whatsapp-why" />
                    <span className="text-sm">
                      <span className="mr-1.5 inline-block rounded-full bg-paper-2 px-2 py-0.5 text-[0.7rem] font-semibold text-muted">{c.whatsappOptional}</span>
                      <span className="font-semibold text-ink">{c.whatsapp}</span>
                      <span id="f-whatsapp-why" className="mt-1 block text-muted">{c.whatsappWhy}</span>
                    </span>
                  </label>
                </div>
                {TURNSTILE_SITEKEY && (
                  <>
                    <Turnstile lang={lang} resetKey={captchaReset} onToken={(tok) => { setCaptcha(tok); if (tok) setErrors((e) => ({ ...e, captcha: undefined })); }} />
                    {errors.captcha && <p className="-mt-3 text-sm text-ember-deep sm:col-span-6">{errors.captcha}</p>}
                  </>
                )}
              </div>
              {formError && formError.kind !== "slot_full" && <ErrorNote className="mt-6" lang={lang} error={formError} />}
              <div className="mt-10 flex items-center justify-between gap-4">
                <button type="button" className="btn btn-ghost" onClick={() => go(1)}>
                  {c.back}
                </button>
                <button type="submit" className="btn btn-ember min-w-[12rem]" disabled={submitting} aria-busy={submitting}>
                  {submitting ? c.booking : c.confirm}
                </button>
              </div>
            </motion.form>
          )}

          {step === 3 && done && (
            <motion.section key="s3" initial={{ opacity: 0, scale: reduce ? 1 : 0.98 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.6, ease: EASE }}>
              <Ticket lang={lang} done={done} c={c} />
            </motion.section>
          )}
        </AnimatePresence>
      </div>

      {step < 3 && (
        <aside className="lg:sticky lg:top-28 lg:self-start">
          <div className="rounded-3xl bg-card p-6 ring-1 ring-rule">
            <p className="eyebrow">{c.summary}</p>
            <dl className="mt-5 space-y-4 text-[0.95rem]">
              <SummaryRow label={c.steps[0]!} value={service ? name(service) : "—"} onEdit={service && step > 0 ? () => go(0) : undefined} edit={c.change} />
              <SummaryRow
                label={c.steps[1]!}
                value={date && slot ? `${formatDateLong(date, lang)}, ${formatTimeFor(slot, lang)}` : date ? formatDateLong(date, lang) : "—"}
                onEdit={slot && step > 1 ? () => go(1) : undefined}
                edit={c.change}
              />
            </dl>
            {service && (lang === "hi" ? service.prepHi : service.prepEn) && (
              <div className="mt-6 border-t border-rule pt-5">
                <p className="eyebrow">{c.prep}</p>
                <p className="mt-2 text-sm text-muted">{lang === "hi" ? service.prepHi : service.prepEn}</p>
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}

function SummaryRow({ label, value, onEdit, edit }: { label: string; value: string; onEdit?: () => void; edit: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <dt className="text-xs text-faint">{label}</dt>
        <dd className="mt-0.5 font-medium text-ink">{value}</dd>
      </div>
      {onEdit && (
        <button type="button" onClick={onEdit} className="text-sm font-semibold text-ember hover:underline">
          {edit}
        </button>
      )}
    </div>
  );
}

function Field({ id, label, hint, error, className, children }: { id: string; label: string; hint?: string; error?: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-2 block text-sm font-medium text-ink-2">
        {label}
      </label>
      {children}
      {error ? <p className="mt-2 text-sm text-ember-deep">{error}</p> : hint ? <p className="mt-2 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

function Ticket({ lang, done, c }: { lang: Lang; done: Done; c: (typeof COPY)["hi"] }) {
  const [copied, setCopied] = useState(false);
  const [b, setB] = useState(done.booking);
  const manage = new URL(done.manageUrl, "https://x");
  return (
    <div className="mx-auto max-w-2xl">
      <div className="flex items-center gap-3 text-sage">
        <span className="grid size-10 place-items-center rounded-full bg-sage text-white">
          <svg width="20" height="20" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
            <path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" />
          </svg>
        </span>
        <h2 className="display text-3xl text-ink sm:text-4xl">{c.doneTitle}</h2>
      </div>
      <p className="mt-3 text-lg text-ink-2">{!done.optIn ? c.doneSubNoOptIn : done.auto ? c.doneSubAuto : done.whatsappUrl ? c.doneSub : c.doneSubNoWa}</p>

      {/* Ticket with a perforated edge, like the paper token at reception. */}
      <div className="relative mt-8 overflow-hidden rounded-[1.75rem] bg-ink text-paper">
        <div className="grid gap-6 p-7 sm:grid-cols-[1fr_auto] sm:p-9">
          <div>
            <p className="text-sm text-paper/60">{lang === "hi" ? b.serviceNameHi : b.serviceNameEn}</p>
            <p className="display mt-2 text-3xl">{formatDateLong(b.date, lang)}</p>
            <p className="num mt-1 text-xl text-paper/85">{formatTimeFor(b.slotStart, lang)}</p>
            <p className="mt-5 text-sm text-paper/60">{b.patientName} · +91 ••••• •{b.phoneLast4}</p>
          </div>
          <div className="flex items-end gap-8 sm:flex-col sm:items-end sm:justify-between sm:gap-0 sm:text-right">
            <div>
              <p className="text-xs tracking-wider text-paper/50 uppercase">{c.token}</p>
              <p className="num display text-4xl whitespace-nowrap text-ember sm:text-5xl">{b.token}</p>
            </div>
            <div>
              <p className="text-xs tracking-wider text-paper/50 uppercase">{c.id}</p>
              <p className="num mt-1 font-mono text-lg tracking-[0.2em]">{b.code}</p>
            </div>
          </div>
        </div>
        <div className="relative border-t border-dashed border-white/20 px-7 py-4 text-sm text-paper/70 sm:px-9">
          <span className="absolute -top-3 -left-3 size-6 rounded-full bg-paper" aria-hidden="true" />
          <span className="absolute -top-3 -right-3 size-6 rounded-full bg-paper" aria-hidden="true" />
          {c.arrive}
        </div>
      </div>

      <PayOnline lang={lang} code={b.code} t={manage.searchParams.get("t") ?? ""} booking={b} onPaid={setB} />

      {done.optIn && done.whatsappUrl && done.auto && (
        <a href={done.whatsappUrl} target="_blank" rel="noopener" className="link-underline mt-5 inline-block text-sm font-semibold text-muted">
          {c.noMsg}
        </a>
      )}
      {done.optIn && done.whatsappUrl && !done.auto && (
        <div className="mt-6">
          <a href={done.whatsappUrl} target="_blank" rel="noopener" className="btn btn-ember h-14 w-full text-base">
            <svg width="22" height="22" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
              <path d="M187.58,144.84l-32-16a8,8,0,0,0-8,.5l-14.69,9.8a40.55,40.55,0,0,1-16-16l9.8-14.69a8,8,0,0,0,.5-8l-16-32A8,8,0,0,0,104,64a40,40,0,0,0-40,40,88.1,88.1,0,0,0,88,88,40,40,0,0,0,40-40A8,8,0,0,0,187.58,144.84ZM152,176a72.08,72.08,0,0,1-72-72A24,24,0,0,1,99.29,80.46l11.48,23L101,118a8,8,0,0,0-.73,7.51,56.47,56.47,0,0,0,30.15,30.15A8,8,0,0,0,138,155l14.61-9.74,23,11.48A24,24,0,0,1,152,176ZM128,24A104,104,0,0,0,36.18,176.88L24.83,210.93a16,16,0,0,0,20.24,20.24l34.05-11.35A104,104,0,1,0,128,24Zm0,192a87.87,87.87,0,0,1-44.06-11.81,8,8,0,0,0-6.54-.67L40,216,52.47,178.6a8,8,0,0,0-.66-6.54A88,88,0,1,1,128,216Z" />
            </svg>
            {c.waCta}
          </a>
          <p className="mt-2 text-center text-sm text-muted">{c.waNote}</p>
        </div>
      )}

      {(lang === "hi" ? b.prepHi : b.prepEn) && (
        <div className="mt-8 rounded-2xl bg-card p-5 ring-1 ring-rule">
          <p className="eyebrow">{c.prep}</p>
          <p className="mt-2 text-ink-2">{lang === "hi" ? b.prepHi : b.prepEn}</p>
        </div>
      )}

      <div className="mt-8 rounded-2xl bg-paper-2 p-5">
        <p className="text-sm text-ink-2">{c.saveNote}</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <a href={localManageHref(done.manageUrl, lang)} className="btn btn-primary !min-h-11 text-sm">
            {c.manage}
          </a>
          <button
            type="button"
            className="btn btn-ghost !min-h-11 text-sm"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(done.manageUrl);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              } catch {}
            }}
          >
            {copied ? c.copied : c.copy}
          </button>
          <a
            className="btn btn-ghost !min-h-11 text-sm"
            download={`dsp-booking-${b.code}.ics`}
            href={icsFor({ code: b.code, date: b.date, slotStart: b.slotStart, slotEnd: b.slotEnd, service: lang === "hi" ? b.serviceNameHi : b.serviceNameEn, token: b.token, url: done.manageUrl })}
          >
            {c.calendar}
          </a>
        </div>
      </div>

      <div className="mt-8">
        <p className="eyebrow">{c.howTitle}</p>
        <ol className="mt-4 space-y-3">
          {(done.optIn ? c.how : c.howNoOptIn).map((line, i) => (
            <li key={i} className="flex gap-3 text-ink-2">
              <span className="num grid size-7 shrink-0 place-items-center rounded-full bg-ink text-xs font-semibold text-paper">{i + 1}</span>
              <span className="pt-0.5">{line}</span>
            </li>
          ))}
        </ol>
      </div>
      <a href={typeof window !== "undefined" ? window.location.pathname : "/book"} className="link-underline mt-8 inline-block text-sm font-semibold text-muted">
        {c.another}
      </a>
    </div>
  );
}
