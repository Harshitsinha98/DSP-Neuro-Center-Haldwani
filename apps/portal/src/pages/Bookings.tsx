import { STATUS_FLOW, addDays, displayMobile, formatDateLong, formatTime12, istNow, type AppointmentStatus } from "@dsp/shared";
import { ArrowsClockwise, CaretLeft, CaretRight, DotsThreeVertical, Phone, Plus, WhatsappLogo } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import BookingSheet from "../components/BookingSheet";
import { Empty, PageHead, Sheet, Skeleton, StatusBadge, statusText, useAsync, useDialog, useToast } from "../components/ui";
import { get, patch, type Appointment, type Service } from "../lib/api";
import { useAuth } from "../lib/auth";

const NEXT_ACTION: Partial<Record<AppointmentStatus, { to: AppointmentStatus; label: string }>> = {
  booked: { to: "arrived", label: "Arrived" },
  confirmed: { to: "arrived", label: "Arrived" },
  arrived: { to: "in_consultation", label: "Send in" },
  in_consultation: { to: "completed", label: "Done" },
};

/** The day list says if the visit is in the clinic workflow (stage) and if work was done or billed (locked). */
type ListRow = Appointment & { stage?: string | null; locked?: number };
/**
 * Status changes the Bookings page offers. A visit in the clinic workflow is
 * completed from the Front desk (Bill & complete), and one with work done or
 * a bill can't be cancelled here, so no charges are lost.
 */
function allowedFrom(a: ListRow): AppointmentStatus[] {
  return (STATUS_FLOW[a.status as AppointmentStatus] ?? []).filter((s) => !(s === "completed" && a.stage) && !(s === "cancelled" && a.locked));
}

function beep() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.connect(g);
    g.connect(ctx.destination);
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
    o.start();
    o.stop(ctx.currentTime + 0.45);
  } catch {}
}

export default function Bookings() {
  const { can } = useAuth();
  const toast = useToast();
  const dialog = useDialog();
  const today = istNow().date;
  const [date, setDate] = useState(today);
  const [service, setService] = useState<string>("all");
  const [booking, setBooking] = useState(false);
  const [menuFor, setMenuFor] = useState<Appointment | null>(null);
  const [rescheduleFor, setRescheduleFor] = useState<Appointment | null>(null);
  const settings = useAsync(() => get<{ services: Service[] }>("/settings"), []);
  const list = useAsync(() => get<{ appointments: Appointment[] }>(`/appointments?date=${date}`), [date]);
  const unverified = useAsync(() => get<{ appointments: Appointment[] }>("/appointments/unverified"), []);
  const since = useRef(new Date().toISOString());
  const manage = can("bookings.manage");

  // Poll for changes (new online bookings, WhatsApp confirmations) every 20 s.
  useEffect(() => {
    // Permission is asked only from "Turn on alerts" (Shell), never on page load.
    const id = setInterval(async () => {
      try {
        const r = await get<{ now: string; appointments: Appointment[] }>(`/appointments/changes?since=${encodeURIComponent(since.current)}`);
        since.current = r.now;
        if (!r.appointments.length) return;
        const fresh = r.appointments.filter((a) => a.source === "online" && a.created_at === a.updated_at);
        for (const a of fresh) {
          const text = `New booking: ${a.patient_name} · ${a.service_name_en} · ${formatDateLong(a.date, "en")} ${formatTime12(a.slot_start)}`;
          toast(text, "info");
          if ("Notification" in window && Notification.permission === "granted" && document.hidden) new Notification("DSP Neuro Center", { body: text, icon: "/icon.svg" });
        }
        if (fresh.length) beep();
        list.reload();
        unverified.reload();
      } catch {}
    }, 20_000);
    return () => clearInterval(id);
  }, [list.reload, unverified.reload]);

  const services = settings.data?.services.filter((s) => s.active) ?? [];
  const rows = useMemo(() => (list.data?.appointments ?? []).filter((a) => service === "all" || a.service_id === service), [list.data, service]);
  const counts = useMemo(() => {
    const c = { total: 0, waiting: 0, done: 0, cancelled: 0 };
    for (const a of rows) {
      if (a.status === "cancelled") c.cancelled++;
      else {
        c.total++;
        if (a.status === "arrived") c.waiting++;
        if (a.status === "completed") c.done++;
      }
    }
    return c;
  }, [rows]);
  const groups = useMemo(() => {
    const m = new Map<string, Appointment[]>();
    for (const a of rows) m.set(a.slot_start, [...(m.get(a.slot_start) ?? []), a]);
    return [...m.entries()];
  }, [rows]);

  async function setStatus(a: Appointment, to: AppointmentStatus, reason?: string) {
    try {
      const r = await patch<{ appointment: Appointment }>(`/appointments/${a.id}/status`, { status: to, reason });
      list.setData((d) => (d ? { ...d, appointments: d.appointments.map((x) => (x.id === a.id ? { ...x, ...r.appointment } : x)) } : d));
      list.reload();
      if (to === "confirmed") unverified.reload();
      toast(`${a.patient_name}: ${statusText(to)}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  }

  return (
    <>
      <PageHead
        title="Bookings"
        sub={formatDateLong(date, "en")}
        actions={
          manage && (
            <button type="button" className="btn btn-ember" onClick={() => setBooking(true)}>
              <Plus size={18} weight="bold" /> New booking
            </button>
          )
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-xl bg-card p-1 ring-1 ring-rule">
          <button type="button" className="grid size-9 place-items-center rounded-lg hover:bg-paper-2" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day">
            <CaretLeft size={18} />
          </button>
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="num h-9 rounded-lg bg-transparent px-2 text-sm font-semibold" aria-label="Date" />
          <button type="button" className="grid size-9 place-items-center rounded-lg hover:bg-paper-2" onClick={() => setDate(addDays(date, 1))} aria-label="Next day">
            <CaretRight size={18} />
          </button>
        </div>
        {date !== today && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDate(today)}>
            Today
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => list.reload()} aria-label="Refresh">
          <ArrowsClockwise size={16} />
        </button>
        <div className="-mx-1 flex max-w-full gap-1.5 overflow-x-auto px-1">
          {[{ id: "all", code: "All", name_en: "All" } as Service, ...services].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setService(s.id)}
              className={`btn btn-sm shrink-0 ${service === s.id ? "btn-primary" : "btn-ghost"}`}
              aria-pressed={service === s.id}
            >
              {s.id === "all" ? "All services" : s.name_en}
            </button>
          ))}
        </div>
      </div>

      <dl className="mb-6 grid grid-cols-3 gap-3">
        {[
          ["Booked", counts.total],
          ["Waiting", counts.waiting],
          ["Done", counts.done],
        ].map(([k, v]) => (
          <div key={k} className="card px-4 py-3">
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="num mt-0.5 text-2xl font-semibold">{v}</dd>
          </div>
        ))}
      </dl>

      {(unverified.data?.appointments.length ?? 0) > 0 && (
        <section className="mb-6 rounded-2xl bg-amber-soft p-4">
          <p className="font-semibold text-amber">
            {unverified.data!.appointments.length} online booking{unverified.data!.appointments.length > 1 ? "s" : ""} not confirmed on WhatsApp yet
          </p>
          <p className="mt-0.5 text-sm text-ink-2">Call these patients to confirm, then mark them confirmed.</p>
          <ul className="mt-3 divide-y divide-amber/15">
            {unverified.data!.appointments.slice(0, 6).map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>
                  <span className="font-semibold">{a.patient_name}</span> · {a.service_name_en} · {formatDateLong(a.date, "en")} {formatTime12(a.slot_start)}
                </span>
                <span className="flex gap-2">
                  <a href={`tel:+${a.patient_phone}`} className="btn btn-ghost btn-sm">
                    <Phone size={15} /> <span className="num">{displayMobile(a.patient_phone)}</span>
                  </a>
                  {manage && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setStatus(a, "confirmed")}>
                      Mark confirmed
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {list.loading && !list.data ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : list.error ? (
        <Empty title="Could not load bookings">{list.error}</Empty>
      ) : groups.length === 0 ? (
        <Empty title="No bookings for this day">{manage ? "Use “New booking” for phone or walk-in patients." : null}</Empty>
      ) : (
        <div className="space-y-6">
          {groups.map(([slot, items]) => (
            <section key={slot}>
              <h2 className="num mb-2 text-sm font-semibold text-muted">{formatTime12(slot)}</h2>
              <ul className="card divide-y divide-rule overflow-hidden">
                <AnimatePresence initial={false}>
                  {items.map((a) => {
                    const step = NEXT_ACTION[a.status as AppointmentStatus];
                    const next = step && allowedFrom(a).includes(step.to) ? step : undefined;
                    return (
                      <motion.li key={a.id} layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} className={`flex items-center gap-3 px-4 py-3 ${a.status === "cancelled" ? "opacity-55" : ""}`}>
                        <span className={`num grid h-12 w-[4.2rem] shrink-0 place-items-center rounded-xl text-sm font-bold ${a.status === "in_consultation" ? "bg-ember text-white" : "bg-paper-2"}`}>{a.token}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <Link to={`/patients/${a.patient_id}`} className="truncate font-semibold hover:underline">
                              {a.patient_name}
                            </Link>
                            <StatusBadge status={a.status} />
                            {a.is_followup === 1 && <span className="rounded-full bg-sage-soft px-2 py-0.5 text-xs font-semibold text-sage">Follow-up</span>}
                            {a.referred === 1 && <span className="rounded-full bg-paper-2 px-2 py-0.5 text-xs font-semibold text-muted">Doctor referred</span>}
                          </div>
                          <p className="mt-0.5 truncate text-sm text-muted">
                            {[a.patient_age ? `${a.patient_age}y` : null, a.patient_gender?.[0]?.toUpperCase(), service === "all" ? a.service_name_en : null, a.source.replace("_", "-"), a.complaint].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        <a href={`tel:+${a.patient_phone}`} className="hidden size-10 shrink-0 place-items-center rounded-xl ring-1 ring-rule hover:ring-ink sm:grid" aria-label={`Call ${a.patient_name}`}>
                          <Phone size={18} />
                        </a>
                        {manage && next && (
                          <button type="button" className="btn btn-primary btn-sm shrink-0" onClick={() => setStatus(a, next.to)}>
                            {next.label}
                          </button>
                        )}
                        {manage && (
                          <button type="button" className="grid size-10 shrink-0 place-items-center rounded-xl hover:bg-paper-2" onClick={() => setMenuFor(a)} aria-label={`More actions for ${a.patient_name}`}>
                            <DotsThreeVertical size={20} weight="bold" />
                          </button>
                        )}
                      </motion.li>
                    );
                  })}
                </AnimatePresence>
              </ul>
            </section>
          ))}
        </div>
      )}

      <Sheet open={!!menuFor} onClose={() => setMenuFor(null)} title={menuFor ? `${menuFor.patient_name} · ${menuFor.token}` : ""}>
        {menuFor && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2 text-sm">
              <StatusBadge status={menuFor.status} />
              <span className="text-muted">
                Booking ID <span className="num font-semibold text-ink">{menuFor.code}</span> · {menuFor.patient_uid}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <a href={`tel:+${menuFor.patient_phone}`} className="btn btn-ghost">
                <Phone size={18} /> Call
              </a>
              <a href={`https://wa.me/${menuFor.patient_phone}`} target="_blank" rel="noopener" className="btn btn-ghost">
                <WhatsappLogo size={18} /> WhatsApp
              </a>
            </div>
            <div>
              <p className="label">Change status</p>
              <div className="flex flex-wrap gap-2">
                {allowedFrom(menuFor).map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`btn btn-sm ${s === "cancelled" || s === "no_show" ? "btn-danger" : "btn-ghost"}`}
                    onClick={async () => {
                      let reason: string | undefined;
                      if (s === "cancelled") {
                        const r = await dialog.prompt({ title: `Cancel ${menuFor.patient_name}'s booking?`, label: "Reason for cancelling (optional)", confirm: "Cancel booking", cancel: "Keep booking", danger: true });
                        // Closing the dialog keeps the booking as it is.
                        if (r === null) return;
                        reason = r || undefined;
                      }
                      await setStatus(menuFor, s, reason);
                      setMenuFor(null);
                    }}
                  >
                    {statusText(s)}
                  </button>
                ))}
              </div>
              {((menuFor as ListRow).stage && (menuFor as ListRow).stage !== "done") || (menuFor as ListRow).locked ? (
                <p className="mt-2 text-xs text-muted">This patient is in the clinic{(menuFor as ListRow).locked ? " and has tests or a bill" : ""}. Complete the visit from the Front desk with Bill & complete.</p>
              ) : null}
            </div>
            {["booked", "confirmed"].includes(menuFor.status) && (
              <button
                type="button"
                className="btn btn-primary w-full"
                onClick={() => {
                  setRescheduleFor(menuFor);
                  setMenuFor(null);
                }}
              >
                Reschedule
              </button>
            )}
            <Link to={`/patients/${menuFor.patient_id}`} className="btn btn-ghost w-full">
              Open patient record
            </Link>
          </div>
        )}
      </Sheet>

      {booking && (
        <BookingSheet
          services={services}
          initialDate={date}
          onClose={() => setBooking(false)}
          onDone={(a) => {
            setBooking(false);
            if (a.date !== date) setDate(a.date);
            else list.reload();
            toast(`Booked ${a.patient_name} · token ${a.token}`);
          }}
        />
      )}
      {rescheduleFor && (
        <BookingSheet
          services={services}
          initialDate={rescheduleFor.date}
          reschedule={rescheduleFor}
          onClose={() => setRescheduleFor(null)}
          onDone={(a) => {
            setRescheduleFor(null);
            list.reload();
            toast(`Moved to ${formatDateLong(a.date, "en")} ${formatTime12(a.slot_start)} · ${a.token}`);
          }}
        />
      )}
    </>
  );
}
