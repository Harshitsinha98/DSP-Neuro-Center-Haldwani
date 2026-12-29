import { BOOKING_SOURCES, addDays, displayMobile, formatDateLong, formatTime12, istNow, type DayPlan, type SlotRules } from "@dsp/shared";
import { MagnifyingGlass, UserPlus, Warning } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { get, patch, post, type Appointment, type Service } from "../lib/api";
import { Field, Sheet, Toggle, useToast } from "./ui";

type PatientHit = { id: string; uid: string; name: string; phone: string; age: number | null; gender: string | null };

export type PhoneMatch = PatientHit & { updated_at: string;  today: { id: string; token: string; service_id: string; service_name_en: string; slot_start: string; status: string }[] };

/** Patients already registered on a mobile number, looked up once 10 digits are typed. */
export function usePhoneMatches(phone: string) {
  const [matches, setMatches] = useState<PhoneMatch[]>([]);
  const digits = phone.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  useEffect(() => {
    if (digits.length !== 10) return setMatches([]);
    let live = true;
    const t = setTimeout(() => {
      get<{ patients: PhoneMatch[] }>(`/patients/by-phone?phone=${digits}`)
        .then((r) => live && setMatches(r.patients))
        .catch(() => live && setMatches([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [digits]);
  return matches;
}


/** Staff booking for phone and walk-in patients, also used to reschedule. */
export default function BookingSheet({
  services,
  initialDate,
  reschedule,
  presetPatient,
  defaultSource = "phone",
  onClose,
  onDone,
}: {
  services: Service[];
  initialDate: string;
  reschedule?: Appointment;
  presetPatient?: PatientHit;
  defaultSource?: (typeof BOOKING_SOURCES)[number];
  onClose: () => void;
  onDone: (a: Appointment) => void;
}) {
  const toast = useToast();
  const today = istNow().date;
  const [serviceId, setServiceId] = useState(reschedule?.service_id ?? services[0]?.id ?? "");
  const [date, setDate] = useState(initialDate < today ? today : initialDate);
  const [plan, setPlan] = useState<{ plan: DayPlan; rules: SlotRules } | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [overbook, setOverbook] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PatientHit[]>([]);
  const [patient, setPatient] = useState<PatientHit | null>(presetPatient ?? null);
  const [newP, setNewP] = useState({ name: "", phone: "", age: "", gender: "" });
  const [creating, setCreating] = useState(false);
  const [source, setSource] = useState<(typeof BOOKING_SOURCES)[number]>(defaultSource);
  const [complaint, setComplaint] = useState("");
  const [optIn, setOptIn] = useState(true);
  const [sendConfirm, setSendConfirm] = useState(true);
  const [busy, setBusy] = useState(false);
  const [leaveOk, setLeaveOk] = useState(false);
  // Same mobile number: existing records while typing a new patient, and today's bookings of the picked one.
  const typedMatches = usePhoneMatches(!reschedule && !patient && creating ? newP.phone : "");
  const pickedToday = usePhoneMatches(!reschedule && patient ? patient.phone ?? "" : "").find((m) => m.id === patient?.id)?.today ?? [];

  useEffect(() => {
    if (!serviceId) return;
    setPlan(null);
    setSlot(null);
    setLeaveOk(false);
    get<{ plan: DayPlan; rules: SlotRules }>(`/appointments/plan?date=${date}&service=${serviceId}`).then(setPlan).catch(() => {});
  }, [serviceId, date]);

  useEffect(() => {
    if (reschedule || patient || q.trim().length < 2) return setHits([]);
    const t = setTimeout(() => get<{ patients: PatientHit[] }>(`/patients?q=${encodeURIComponent(q.trim())}`).then((r) => setHits(r.patients)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q, patient, reschedule]);

  const slots = plan?.plan.sessions.flatMap((s) => s.slots) ?? [];
  const chosen = slots.find((s) => s.start === slot);
  const needsOverbook = chosen ? chosen.available === 0 : false;
  const leave = (plan?.plan as (DayPlan & { doctorLeave?: { doctorName: string; reason: string | null } }) | undefined)?.doctorLeave;
  const ready = Boolean(serviceId && slot && (reschedule || patient || (newP.name.trim().length >= 2 && newP.phone.replace(/\D/g, "").length >= 10)) && (!needsOverbook || overbook) && (!leave || leaveOk));

  async function submit() {
    if (!ready || busy) return;
    setBusy(true);
    try {
      if (reschedule) {
        const r = await patch<{ appointment: Appointment }>(`/appointments/${reschedule.id}/reschedule`, { date, slot, overbook: overbook || (Boolean(leave) && leaveOk) });
        onDone(r.appointment);
      } else {
        const r = await post<{ appointment: Appointment; confirmation: string | null }>("/appointments", {
          serviceId,
          date,
          slot,
          patientId: patient?.id,
          patient: patient ? undefined : { name: newP.name.trim(), phone: newP.phone, age: newP.age ? Number(newP.age) : null, gender: newP.gender || null },
          source,
          complaint: complaint.trim() || null,
          whatsappOptIn: optIn,
          sendConfirmation: optIn && sendConfirm,
          // Booking on a doctor's leave day needs the same "add anyway" as a full slot.
          overbook: overbook || (Boolean(leave) && leaveOk),
        });
        if (r.confirmation && r.confirmation !== "sent") toast(`WhatsApp confirmation ${r.confirmation}`, "info");
        onDone(r.appointment);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={reschedule ? `Reschedule ${reschedule.patient_name}` : "New booking"} wide>
      <div className="space-y-6">
        {!reschedule && (
          <section>
            <p className="label">Patient</p>
            {patient ? (
              <>
                <div className="flex items-center justify-between gap-3 rounded-xl bg-paper-2 px-4 py-3">
                  <div>
                    <p className="font-semibold">{patient.name}</p>
                    <p className="num text-sm text-muted">
                      {patient.uid} · {displayMobile(patient.phone)}
                    </p>
                  </div>
                  {!presetPatient && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPatient(null)}>
                      Change
                    </button>
                  )}
                </div>
                {pickedToday.length > 0 && (
                  <p className="mt-2 flex items-start gap-2 rounded-xl bg-amber-soft px-3 py-2 text-sm text-amber">
                    <Warning size={18} className="mt-0.5 shrink-0" />
                    <span>
                      Already booked today: {pickedToday.map((a) => `${a.token} ${a.service_name_en} at ${formatTime12(a.slot_start)}`).join("; ")}
                    </span>
                  </p>
                )}
              </>
            ) : creating ? (
              <div className="grid gap-3 sm:grid-cols-6">
                <Field label="Full name" className="sm:col-span-3">
                  <input className="input" value={newP.name} onChange={(e) => setNewP({ ...newP, name: e.target.value })} autoFocus />
                </Field>
                <Field label="Mobile" className="sm:col-span-3">
                  <input className="input num" inputMode="tel" value={newP.phone} onChange={(e) => setNewP({ ...newP, phone: e.target.value })} />
                </Field>
                {typedMatches.length > 0 && (
                  <div className="rounded-xl bg-amber-soft px-4 py-2.5 text-sm sm:col-span-6">
                    <p className="font-semibold text-amber">Already registered on this number. Tap to book for them:</p>
                    <ul className="mt-1 space-y-1">
                      {typedMatches.map((m) => (
                        <li key={m.id}>
                          <button type="button" className="w-full rounded-lg px-2 py-1 text-left hover:bg-white/60" onClick={() => (setPatient(m), setCreating(false))}>
                            <b>{m.name}</b> <span className="num text-muted">{m.uid}</span>
                            {m.age ? ` · ${m.age}y` : ""}
                            {m.today.length > 0 && <span className="text-ember-deep"> · booked today {m.today.map((a) => a.token).join(", ")}</span>}
                          </button>
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-muted">A family member on the same number? Carry on with the new name.</p>
                  </div>
                )}
                <Field label="Age" className="sm:col-span-2">
                  <input className="input num" inputMode="numeric" value={newP.age} onChange={(e) => setNewP({ ...newP, age: e.target.value.replace(/\D/g, "") })} />
                </Field>
                <Field label="Gender" className="sm:col-span-4">
                  <select className="input" value={newP.gender} onChange={(e) => setNewP({ ...newP, gender: e.target.value })}>
                    <option value="">—</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </Field>
                <button type="button" className="text-left text-sm font-semibold text-muted hover:text-ink sm:col-span-6" onClick={() => setCreating(false)}>
                  Search existing patients instead
                </button>
              </div>
            ) : (
              <div>
                <div className="relative">
                  <MagnifyingGlass size={18} className="absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
                  <input className="input !pl-10" placeholder="Search by mobile, name or patient ID" value={q} onChange={(e) => setQ(e.target.value)} />
                </div>
                {hits.length > 0 && (
                  <ul className="mt-2 max-h-56 divide-y divide-rule overflow-y-auto rounded-xl ring-1 ring-rule">
                    {hits.map((h) => (
                      <li key={h.id}>
                        <button type="button" className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-paper-2" onClick={() => setPatient(h)}>
                          <span>
                            <span className="font-medium">{h.name}</span>
                            <span className="num ml-2 text-sm text-muted">{h.uid}</span>
                          </span>
                          <span className="num text-sm text-muted">{displayMobile(h.phone)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm mt-3"
                  onClick={() => {
                    setCreating(true);
                    const digits = q.replace(/\D/g, "");
                    setNewP({ ...newP, phone: digits.length >= 10 ? digits : "", name: digits ? "" : q });
                  }}
                >
                  <UserPlus size={16} /> New patient
                </button>
              </div>
            )}
          </section>
        )}

        <section className="grid gap-3 sm:grid-cols-2">
          <Field label="Service">
            <select className="input" value={serviceId} onChange={(e) => setServiceId(e.target.value)} disabled={!!reschedule}>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name_en}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date">
            <div className="flex gap-2">
              <input type="date" className="input num" min={today} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
              <button type="button" className="btn btn-ghost btn-sm shrink-0 !min-h-11" onClick={() => setDate(addDays(date, 1))}>
                +1 day
              </button>
            </div>
          </Field>
        </section>

        <section>
          <p className="label">
            Time · {formatDateLong(date, "en")}
            {plan && (
              <span className="font-normal text-faint">
                {" "}
                · {plan.rules.slotMinutes} min slots, {plan.rules.patientsPerSlot} patients each
              </span>
            )}
          </p>
          {!plan ? (
            <div className="h-28 animate-pulse rounded-xl bg-paper-2" />
          ) : !plan.plan.open ? (
            <p className="rounded-xl bg-paper-2 px-4 py-3 text-sm">Clinic is closed{plan.plan.closedReason ? `: ${plan.plan.closedReason}` : ""}.</p>
          ) : (
            <div className="space-y-3">
              {plan.plan.sessions.map((s) => (
                <div key={s.session.id}>
                  <p className="mb-1.5 text-xs font-semibold text-faint">{s.session.labelEn}</p>
                  <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
                    {s.slots.map((x) => {
                      const past = date === today && Number(x.start.slice(0, 2)) * 60 + Number(x.start.slice(3)) < istNow().minutes - 15;
                      const full = x.available === 0;
                      return (
                        <button
                          key={x.start}
                          type="button"
                          onClick={() => setSlot(x.start)}
                          aria-pressed={slot === x.start}
                          className={`flex h-12 flex-col items-center justify-center rounded-lg text-xs transition-colors ${
                            slot === x.start ? "bg-ember text-white" : full ? "bg-paper-2 text-faint" : past ? "text-faint ring-1 ring-rule" : "bg-card ring-1 ring-rule hover:ring-ink"
                          }`}
                        >
                          <span className="num font-semibold">{formatTime12(x.start).replace(/ (AM|PM)/, "")}</span>
                          <span className="num opacity-75">{full ? "full" : `${x.available} left`}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          {leave && plan?.plan.open && (
            <div className="mt-3 rounded-xl bg-amber-soft px-4 py-2">
              <Toggle checked={leaveOk} onChange={setLeaveOk} label={`${leave.doctorName} is on leave this day. Book anyway?`} hint={leave.reason ? `Reason: ${leave.reason}. Online booking is closed for this day.` : "Online booking is closed for this day."} />
            </div>
          )}
          {needsOverbook && (
            <div className="mt-3 rounded-xl bg-amber-soft px-4 py-2">
              <Toggle checked={overbook} onChange={setOverbook} label="This slot is full. Add anyway?" hint="The patient gets a token after the day's regular tokens." />
            </div>
          )}
        </section>

        {!reschedule && (
          <section className="grid gap-4 sm:grid-cols-2">
            <Field label="Booked via">
              <select className="input" value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
                <option value="phone">Phone call</option>
                <option value="walk_in">Walk-in (marks as arrived if today)</option>
                <option value="online">Online</option>
              </select>
            </Field>
            <Field label="Problem (optional)">
              <input className="input" value={complaint} onChange={(e) => setComplaint(e.target.value)} />
            </Field>
            <div className="rounded-xl bg-paper-2 px-4 py-1 sm:col-span-2">
              <Toggle checked={optIn} onChange={setOptIn} label="Patient agreed to WhatsApp messages" hint="Needed for reminders and follow-ups." />
              {optIn && <Toggle checked={sendConfirm} onChange={setSendConfirm} label="Send booking confirmation now" />}
            </div>
          </section>
        )}

        <div className="flex justify-end gap-2 border-t border-rule pt-5">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-ember" disabled={!ready || busy} onClick={submit}>
            {busy ? "Saving…" : reschedule ? "Move booking" : "Book token"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
