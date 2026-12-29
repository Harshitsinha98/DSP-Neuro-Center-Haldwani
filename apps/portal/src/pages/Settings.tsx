import { formatDateLong, istNow, weekdayName, type Session, type SlotRules, type WeeklySchedule } from "@dsp/shared";
import { Plus, Trash } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useState } from "react";
import { Field, PageHead, Sheet, Skeleton, Toggle, useAsync, useToast } from "../components/ui";
import { del, get, post, put, type Service } from "../lib/api";
import { useAuth } from "../lib/auth";
import WhatsAppSettings from "./WhatsAppSettings";
import { RxPaper, type RxPad } from "@dsp/ui";

type AllSettings = {
  clinic: Record<string, any>;
  schedule: WeeklySchedule;
  slot_rules: SlotRules;
  display: { showFees: boolean; onlinePayment?: boolean };
  rx_pad: RxPad | null;
  razorpayReady: boolean;
  reminders: Record<string, any>;
  services: Service[];
  closures: { date: string; reason: string }[];
};

const TABS = [
  ["timings", "Timings & slots"],
  ["services", "Services & fees"],
  ["holidays", "Holidays"],
  ["reminders", "Reminders"],
  ["whatsapp", "WhatsApp"],
  ["tv", "TV screen"],
  ["rxpad", "Prescription pad"],
  ["clinic", "Clinic info"],
] as const;

export default function Settings() {
  const s = useAsync(() => get<AllSettings>("/settings"), []);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("timings");
  return (
    <>
      <PageHead title="Settings" sub="Changes go live on the website within a minute." />
      <div className="mb-6 flex gap-1 overflow-x-auto border-b border-rule" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`relative shrink-0 px-4 py-3 text-sm font-semibold ${tab === k ? "text-ink" : "text-muted hover:text-ink"}`}>
            {label}
            {tab === k && <motion.span layoutId="settings-tab" className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-ember" />}
          </button>
        ))}
      </div>
      {!s.data ? (
        <Skeleton className="h-96" />
      ) : (
        <>
          {tab === "timings" && <Timings data={s.data} onSaved={s.reload} />}
          {tab === "services" && <Services data={s.data} onSaved={s.reload} />}
          {tab === "holidays" && <Holidays data={s.data} onSaved={s.reload} />}
          {tab === "reminders" && <Reminders data={s.data} onSaved={s.reload} />}
          {tab === "whatsapp" && <WhatsAppSettings />}
          {tab === "tv" && <TvSettings />}
          {tab === "rxpad" && <RxPadSettings data={s.data} onSaved={s.reload} />}
          {tab === "clinic" && <Clinic data={s.data} onSaved={s.reload} />}
        </>
      )}
    </>
  );
}

function useSave() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return {
    busy,
    save: async (fn: () => Promise<unknown>, done: string) => {
      setBusy(true);
      try {
        await fn();
        toast(done);
        return true;
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), "error");
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}

const ORDER = [1, 2, 3, 4, 5, 6, 0];
const dateFor = (wd: number) => `2026-01-${String(4 + wd).padStart(2, "0")}`;

function Timings({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const [schedule, setSchedule] = useState<WeeklySchedule>(data.schedule);
  const [rules, setRules] = useState<SlotRules>(data.slot_rules);
  const { busy, save } = useSave();
  const perHour = Math.round((60 / rules.slotMinutes) * rules.patientsPerSlot);
  const setDay = (wd: number, sessions: Session[]) => setSchedule(schedule.map((d, i) => (i === wd ? sessions : d)));

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <section className="card p-5">
        <h2 className="font-semibold">OPD timings</h2>
        <p className="mt-1 text-sm text-muted">Each day can have up to four sessions. A day with no session is closed.</p>
        <ul className="mt-5 divide-y divide-rule">
          {ORDER.map((wd) => {
            const sessions = schedule[wd] ?? [];
            return (
              <li key={wd} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start">
                <span className="w-28 shrink-0 pt-2.5 font-semibold">{weekdayName(dateFor(wd), "en")}</span>
                <div className="flex-1 space-y-2">
                  {sessions.length === 0 && <p className="pt-2.5 text-sm text-faint">Closed</p>}
                  {sessions.map((s, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <input className="input !w-28" value={s.labelEn} aria-label="Session name" onChange={(e) => setDay(wd, sessions.map((x, j) => (j === i ? { ...x, labelEn: e.target.value, id: e.target.value.toLowerCase().replace(/\W+/g, "-") || x.id } : x)))} />
                      <input type="time" className="input num !w-32" value={s.start} aria-label="Start" onChange={(e) => setDay(wd, sessions.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
                      <span className="text-muted">to</span>
                      <input type="time" className="input num !w-32" value={s.end} aria-label="End" onChange={(e) => setDay(wd, sessions.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
                      <button type="button" className="grid size-10 place-items-center rounded-xl text-muted hover:bg-ember-soft hover:text-ember-deep" aria-label="Remove session" onClick={() => setDay(wd, sessions.filter((_, j) => j !== i))}>
                        <Trash size={18} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2 sm:pt-0.5">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={sessions.length >= 4}
                    onClick={() => setDay(wd, [...sessions, { id: `s${sessions.length + 1}`, labelEn: sessions.length ? "Evening" : "Morning", labelHi: sessions.length ? "शाम" : "सुबह", start: sessions.length ? "16:00" : "10:00", end: sessions.length ? "18:00" : "14:00" }])}
                  >
                    <Plus size={14} /> Session
                  </button>
                  {wd !== 1 && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDay(wd, (schedule[1] ?? []).map((x) => ({ ...x })))}>
                      Same as Mon
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          className="btn btn-primary mt-4"
          disabled={busy}
          onClick={async () => {
            const withHi = schedule.map((d) => d.map((s) => ({ ...s, labelHi: s.labelHi || s.labelEn, id: s.id || s.labelEn.toLowerCase() })));
            if (await save(() => put("/settings/schedule", withHi), "Timings saved")) onSaved();
          }}
        >
          Save timings
        </button>
      </section>

      <section className="card h-fit p-5">
        <h2 className="font-semibold">Slots and tokens</h2>
        <p className="mt-1 text-sm text-muted">Default for all services. A service can override this in “Services & fees”.</p>
        <div className="mt-5 space-y-4">
          <Field label="Slot length (minutes)">
            <select className="input" value={rules.slotMinutes} onChange={(e) => setRules({ ...rules, slotMinutes: Number(e.target.value) })}>
              {[5, 10, 15, 20, 30, 45, 60].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </Field>
          <Field label="Patients per slot" hint="The average number of patients the doctor sees in one slot.">
            <input type="number" min={1} max={50} className="input num" value={rules.patientsPerSlot} onChange={(e) => setRules({ ...rules, patientsPerSlot: Number(e.target.value) })} />
          </Field>
          <p className="num rounded-xl bg-paper-2 px-4 py-3 text-sm">
            ≈ <b>{perHour}</b> patients per hour
          </p>
          <Field label="Patients can book up to (days ahead)">
            <input type="number" min={1} max={90} className="input num" value={rules.bookingWindowDays} onChange={(e) => setRules({ ...rules, bookingWindowDays: Number(e.target.value) })} />
          </Field>
          <Field label="Stop online booking this many minutes before a slot">
            <input type="number" min={0} max={1440} className="input num" value={rules.minLeadMinutes} onChange={(e) => setRules({ ...rules, minLeadMinutes: Number(e.target.value) })} />
          </Field>
          <button
            type="button"
            className="btn btn-primary w-full"
            disabled={busy}
            onClick={async () => {
              if (await save(() => put("/settings/slot_rules", rules), "Slot rules saved")) onSaved();
            }}
          >
            Save slot rules
          </button>
        </div>
      </section>
    </div>
  );
}

function Services({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const [display, setDisplay] = useState({ showFees: data.display.showFees, onlinePayment: Boolean(data.display.onlinePayment) });
  const [editing, setEditing] = useState<Service | "new" | null>(null);
  const { save } = useSave();
  const setD = async (next: typeof display, msg: string) => {
    const prev = display;
    setDisplay(next);
    if (!(await save(() => put("/settings/display", next), msg))) setDisplay(prev);
    else onSaved();
  };
  const opd = data.services.find((x) => x.category === "consultation" && x.active && x.fee);
  return (
    <div className="space-y-5">
      <div className="card divide-y divide-rule px-5">
        <div className="py-1">
          <Toggle checked={display.showFees} onChange={(v) => setD({ ...display, showFees: v }, v ? "Fees are now visible on the website" : "Fees hidden from the website")} label="Show fees on the website" hint="Master switch. When on, only services with “Show fee” ticked display their fee." />
        </div>
        <div className="py-1">
          <Toggle
            checked={display.onlinePayment}
            onChange={(v) => setD({ ...display, onlinePayment: v }, v ? "Patients can now pay the OPD fee online" : "Online payment turned off")}
            label="Online OPD fee payment (Razorpay)"
            hint={`After booking, patients see “Pay ${opd?.fee ? `₹${opd.fee}` : "fee"} online” (UPI, card, net banking). Paying is optional; they can still pay at the clinic. Follow-ups and tests are not charged online.`}
          />
          <p className={`mb-3 rounded-xl px-3 py-2 text-sm ${data.razorpayReady ? "bg-sage-soft text-sage" : "bg-amber-soft text-amber"}`}>
            {data.razorpayReady ? "Razorpay keys are set. Payments go straight to the clinic's Razorpay account." : "Razorpay keys are not set yet, so the pay button stays hidden even when this is on. Add them below."}
          </p>
        </div>
      </div>
      <RazorpayKeys onSaved={onSaved} />
      <ul className="card divide-y divide-rule">
        {data.services.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div>
              <p className="font-semibold">
                {s.name_en} <span className="font-normal text-muted">· {s.name_hi}</span>
              </p>
              <p className="num mt-0.5 text-sm text-muted">
                {s.code} · {s.duration_min} min · {s.fee != null ? `₹${s.fee}${s.show_fee ? " (shown)" : " (hidden)"}` : "no fee set"} · {s.bookable_online ? "online booking on" : "clinic only"}
                {s.patients_per_slot ? ` · ${s.patients_per_slot}/slot` : ""}
                {!s.active && " · inactive"}
              </p>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(s)}>
              Edit
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="btn btn-ghost" onClick={() => setEditing("new")}>
        <Plus size={16} /> Add service
      </button>
      {editing && <ServiceSheet service={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onSaved(); }} />}
    </div>
  );
}

function ServiceSheet({ service, onClose, onSaved }: { service: Service | null; onClose: () => void; onSaved: () => void }) {
  const { busy, save } = useSave();
  const doctors = useAsync(() => get<{ doctors: { id: string; name: string; speciality: string; isPrimary: boolean }[] }>("/doctors"), []);
  const [f, setF] = useState({
    slug: service?.slug ?? "",
    code: service?.code ?? "",
    category: service?.category ?? "diagnostics",
    nameEn: service?.name_en ?? "",
    nameHi: service?.name_hi ?? "",
    summaryEn: service?.summary_en ?? "",
    summaryHi: service?.summary_hi ?? "",
    prepEn: service?.prep_en ?? "",
    prepHi: service?.prep_hi ?? "",
    durationMin: service?.duration_min ?? 15,
    fee: service?.fee ?? null,
    showFee: service?.show_fee === 1,
    bookableOnline: service ? service.bookable_online === 1 : true,
    slotMinutes: service?.slot_minutes ?? null,
    patientsPerSlot: service?.patients_per_slot ?? null,
    active: service ? service.active === 1 : true,
    sortOrder: service?.sort_order ?? 100,
    doctorId: service?.doctor_id ?? null,
  });
  const set = (k: keyof typeof f, v: unknown) => setF({ ...f, [k]: v });
  const numOrNull = (v: string) => (v === "" ? null : Number(v));
  return (
    <Sheet open onClose={onClose} title={service ? `Edit ${service.name_en}` : "New service"} wide>
      <form
        className="grid gap-4 sm:grid-cols-6"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await save(() => (service ? put(`/settings/services/${service.id}`, f) : post("/settings/services", f)), "Service saved");
          if (ok) onSaved();
        }}
      >
        <Field label="Name (English)" className="sm:col-span-3">
          <input className="input" required value={f.nameEn} onChange={(e) => set("nameEn", e.target.value)} />
        </Field>
        <Field label="Name (Hindi)" className="sm:col-span-3">
          <input className="input" required value={f.nameHi} onChange={(e) => set("nameHi", e.target.value)} />
        </Field>
        <Field label="Doctor" hint="Patients of this service go to this doctor's queue" className="sm:col-span-6">
          <select className="input" value={f.doctorId ?? ""} onChange={(e) => set("doctorId", e.target.value || null)}>
            <option value="">Clinic doctor (default)</option>
            {(doctors.data?.doctors ?? []).filter((d) => !d.isPrimary).map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
                {d.speciality ? ` · ${d.speciality}` : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Web address" hint="e.g. nerve-test" className="sm:col-span-2">
          <input className="input" required value={f.slug} onChange={(e) => set("slug", e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))} />
        </Field>
        <Field label="Token prefix" hint="2–4 capitals, e.g. OPD" className="sm:col-span-2">
          <input className="input" required value={f.code} onChange={(e) => set("code", e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4))} />
        </Field>
        <Field label="Category" className="sm:col-span-2">
          <select className="input" value={f.category} onChange={(e) => set("category", e.target.value)}>
            <option value="consultation">Consultation</option>
            <option value="diagnostics">Test</option>
            <option value="therapy">Therapy</option>
            <option value="daycare">Day-care</option>
            <option value="surgery">Surgery</option>
          </select>
        </Field>
        <Field label="Short description (English)" className="sm:col-span-3">
          <textarea className="input min-h-20" value={f.summaryEn} onChange={(e) => set("summaryEn", e.target.value)} />
        </Field>
        <Field label="Short description (Hindi)" className="sm:col-span-3">
          <textarea className="input min-h-20" value={f.summaryHi} onChange={(e) => set("summaryHi", e.target.value)} />
        </Field>
        <Field label="Preparation (English)" hint="Sent in the reminder message" className="sm:col-span-3">
          <textarea className="input min-h-20" value={f.prepEn} onChange={(e) => set("prepEn", e.target.value)} />
        </Field>
        <Field label="Preparation (Hindi)" hint="Sent in the reminder message" className="sm:col-span-3">
          <textarea className="input min-h-20" value={f.prepHi} onChange={(e) => set("prepHi", e.target.value)} />
        </Field>
        <Field label="Duration (min)" className="sm:col-span-2">
          <input type="number" className="input num" value={f.durationMin} onChange={(e) => set("durationMin", Number(e.target.value))} />
        </Field>
        <Field label="Fee (₹)" hint="Leave empty if not fixed" className="sm:col-span-2">
          <input type="number" className="input num" value={f.fee ?? ""} onChange={(e) => set("fee", numOrNull(e.target.value))} />
        </Field>
        <Field label="Order on website" className="sm:col-span-2">
          <input type="number" className="input num" value={f.sortOrder} onChange={(e) => set("sortOrder", Number(e.target.value))} />
        </Field>
        <Field label="Slot length override (min)" hint="Empty = clinic default" className="sm:col-span-3">
          <input type="number" className="input num" value={f.slotMinutes ?? ""} onChange={(e) => set("slotMinutes", numOrNull(e.target.value))} />
        </Field>
        <Field label="Patients per slot override" hint="Empty = clinic default" className="sm:col-span-3">
          <input type="number" className="input num" value={f.patientsPerSlot ?? ""} onChange={(e) => set("patientsPerSlot", numOrNull(e.target.value))} />
        </Field>
        <div className="divide-y divide-rule rounded-xl bg-paper-2 px-4 sm:col-span-6">
          <Toggle checked={f.showFee} onChange={(v) => set("showFee", v)} label="Show fee" hint="Only visible when “Show fees on the website” is also on." />
          <Toggle checked={f.bookableOnline} onChange={(v) => set("bookableOnline", v)} label="Patients can book online" />
          <Toggle checked={f.active} onChange={(v) => set("active", v)} label="Active" />
        </div>
        <button type="submit" className="btn btn-primary sm:col-span-6" disabled={busy}>
          Save service
        </button>
      </form>
    </Sheet>
  );
}

function Holidays({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const toast = useToast();
  const [date, setDate] = useState(istNow().date);
  const [reason, setReason] = useState("");
  return (
    <div className="grid gap-6 lg:grid-cols-[22rem_1fr]">
      <form
        className="card h-fit space-y-4 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const r = await post<{ affectedBookings: number }>("/settings/closures", { date, reason });
            toast(r.affectedBookings ? `Closed. ${r.affectedBookings} existing booking(s) on this day need a call.` : "Holiday added", r.affectedBookings ? "info" : "ok");
            setReason("");
            onSaved();
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), "error");
          }
        }}
      >
        <h2 className="font-semibold">Close the clinic on a day</h2>
        <Field label="Date">
          <input type="date" className="input num" min={istNow().date} value={date} onChange={(e) => setDate(e.target.value)} required />
        </Field>
        <Field label="Reason (shown to patients)">
          <input className="input" placeholder="Holi, doctor on leave…" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={2} />
        </Field>
        <button type="submit" className="btn btn-primary w-full">
          Add holiday
        </button>
      </form>
      <section>
        {data.closures.length === 0 ? (
          <p className="card p-5 text-muted">No upcoming holidays.</p>
        ) : (
          <ul className="card divide-y divide-rule">
            {data.closures.map((c) => (
              <li key={c.date} className="flex items-center justify-between gap-3 px-5 py-3">
                <span>
                  <span className="font-semibold">{formatDateLong(c.date, "en")}</span> <span className="text-muted">· {c.reason}</span>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={async () => {
                    await del(`/settings/closures/${c.date}`);
                    onSaved();
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Reminders({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const [r, setR] = useState(data.reminders);
  const { busy, save } = useSave();
  const set = (k: string, v: unknown) => setR({ ...r, [k]: v });
  return (
    <section className="card max-w-2xl p-5">
      <h2 className="font-semibold">Automatic WhatsApp messages</h2>
      <p className="mt-1 text-sm text-muted">Sent only to patients who agreed to WhatsApp messages. Each message costs about ₹0.12 (Meta's charge).</p>
      <div className="mt-4 divide-y divide-rule">
        <div className="py-3">
          <Toggle checked={r.dayBeforeEnabled} onChange={(v) => set("dayBeforeEnabled", v)} label="Reminder the day before" hint="Includes token and preparation instructions." />
          {r.dayBeforeEnabled && (
            <Field label="Send at" className="mt-2 max-w-40">
              <input type="time" className="input num" value={r.dayBeforeAt} onChange={(e) => set("dayBeforeAt", e.target.value)} />
            </Field>
          )}
        </div>
        <div className="py-3">
          <Toggle checked={r.sameDayEnabled} onChange={(v) => set("sameDayEnabled", v)} label="Reminder on the same day" />
          {r.sameDayEnabled && (
            <Field label="Hours before the slot" className="mt-2 max-w-40">
              <input type="number" min={1} max={6} className="input num" value={r.sameDayHoursBefore} onChange={(e) => set("sameDayHoursBefore", Number(e.target.value))} />
            </Field>
          )}
        </div>
        <div className="py-3">
          <Toggle checked={r.followupEnabled} onChange={(v) => set("followupEnabled", v)} label="Follow-up reminder" hint="Before the follow-up date the doctor sets in the visit note." />
          {r.followupEnabled && (
            <Field label="Days before" className="mt-2 max-w-40">
              <input type="number" min={0} max={7} className="input num" value={r.followupDaysBefore} onChange={(e) => set("followupDaysBefore", Number(e.target.value))} />
            </Field>
          )}
        </div>
        <div className="py-3">
          <Toggle checked={r.followupMissedEnabled} onChange={(v) => set("followupMissedEnabled", v)} label="Missed follow-up message" hint="Skipped automatically if the patient has already booked." />
          {r.followupMissedEnabled && (
            <Field label="Days after the follow-up date" className="mt-2 max-w-40">
              <input type="number" min={1} max={30} className="input num" value={r.followupMissedAfterDays} onChange={(e) => set("followupMissedAfterDays", Number(e.target.value))} />
            </Field>
          )}
        </div>
        <div className="py-3">
          <Toggle checked={r.turnSoonEnabled !== false} onChange={(v) => set("turnSoonEnabled", v)} label="“Your turn is coming” message" hint="When patients go in to the doctor, patients who have not reached the clinic yet get a WhatsApp once only a few people are ahead of them." />
          {r.turnSoonEnabled !== false && (
            <Field label="Send when this many patients are ahead" className="mt-2 max-w-40">
              <input type="number" min={1} max={10} className="input num" value={r.turnSoonAhead ?? 3} onChange={(e) => set("turnSoonAhead", Number(e.target.value))} />
            </Field>
          )}
        </div>
        <div className="py-3">
          <Field label="Free follow-up validity (days)" hint="OPD visits within this many days of a consultation are marked as follow-ups." className="max-w-xs">
            <input type="number" min={0} max={60} className="input num" value={r.validityDays} onChange={(e) => set("validityDays", Number(e.target.value))} />
          </Field>
          <Toggle checked={r.validityReminderEnabled} onChange={(v) => set("validityReminderEnabled", v)} label="Tell patients a day before validity ends" />
        </div>
      </div>
      <button type="button" className="btn btn-primary mt-4" disabled={busy} onClick={async () => (await save(() => put("/settings/reminders", r), "Reminder settings saved")) && onSaved()}>
        Save
      </button>
    </section>
  );
}

function Clinic({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const { can } = useAuth();
  const [c, setC] = useState<Record<string, any>>({ ...data.clinic, appointmentPhone: String(data.clinic.appointmentPhone).replace(/^91/, ""), doctorPhone: String(data.clinic.doctorPhone).replace(/^91/, ""), whatsappPhone: String(data.clinic.whatsappPhone).replace(/^91/, "") });
  const { busy, save } = useSave();
  const set = (k: string, v: unknown) => setC({ ...c, [k]: v });
  return (
    <form
      className="card grid max-w-3xl gap-4 p-5 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await save(() => put("/settings/clinic", c), "Clinic details saved")) onSaved();
      }}
    >
      <fieldset disabled={!can("settings.manage")} className="contents">
        <Field label="Name (English)">
          <input className="input" value={c.nameEn} onChange={(e) => set("nameEn", e.target.value)} />
        </Field>
        <Field label="Name (Hindi)">
          <input className="input" value={c.nameHi} onChange={(e) => set("nameHi", e.target.value)} />
        </Field>
        <Field label="Address (English)" className="sm:col-span-2">
          <input className="input" value={c.addressEn} onChange={(e) => set("addressEn", e.target.value)} />
        </Field>
        <Field label="Address (Hindi)" className="sm:col-span-2">
          <input className="input" value={c.addressHi} onChange={(e) => set("addressHi", e.target.value)} />
        </Field>
        <Field label="Appointment phone">
          <input className="input num" value={c.appointmentPhone} onChange={(e) => set("appointmentPhone", e.target.value)} />
        </Field>
        <Field label="WhatsApp number on website">
          <input className="input num" value={c.whatsappPhone} onChange={(e) => set("whatsappPhone", e.target.value)} />
        </Field>
        <Field label="Doctor's mobile">
          <input className="input num" value={c.doctorPhone} onChange={(e) => set("doctorPhone", e.target.value)} />
        </Field>
        <div className="pt-6">
          <Toggle checked={c.showDoctorPhone} onChange={(v) => set("showDoctorPhone", v)} label="Show doctor's mobile on website" />
        </div>
        <Field label="Google Maps link" className="sm:col-span-2">
          <input className="input" value={c.mapsUrl} onChange={(e) => set("mapsUrl", e.target.value)} />
        </Field>
        <Field label="Google rating">
          <input type="number" step="0.1" className="input num" value={c.googleRating ?? ""} onChange={(e) => set("googleRating", e.target.value === "" ? null : Number(e.target.value))} />
        </Field>
        <Field label="Google review count">
          <input type="number" className="input num" value={c.googleReviewCount ?? ""} onChange={(e) => set("googleReviewCount", e.target.value === "" ? null : Number(e.target.value))} />
        </Field>
        <button type="submit" className="btn btn-primary sm:col-span-2" disabled={busy}>
          Save clinic details
        </button>
      </fieldset>
    </form>
  );
}

function TvSettings() {
  const toast = useToast();
  const tv = useAsync(() => get<{ key: string | null }>("/settings/tv"), []);
  const link = tv.data?.key ? `${location.origin}/tv?k=${tv.data.key}` : null;
  const make = async () => {
    if (link && !confirm("Create a new link? Any TV using the old link will stop showing tokens.")) return;
    await post("/settings/tv");
    tv.reload();
  };
  return (
    <section className="card max-w-2xl p-5">
      <h2 className="font-semibold">Waiting-room TV</h2>
      <p className="mt-1 text-sm text-muted">Shows the token in the doctor's cabin, the next patients and who is in tests. Only token numbers are shown, never names. When reception presses “Send to doctor”, the TV rings a bell and announces the token in Hindi and English.</p>
      {!tv.data ? (
        <Skeleton className="mt-4 h-20" />
      ) : link ? (
        <>
          <div className="mt-4 rounded-2xl bg-paper-2 p-4">
            <p className="label">TV link</p>
            <p className="font-mono text-sm break-all">{link}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => navigator.clipboard.writeText(link).then(() => toast("Link copied"))}>
                Copy link
              </button>
              <a href={link} target="_blank" rel="noopener" className="btn btn-ghost btn-sm">
                Open preview
              </a>
              <button type="button" className="btn btn-ghost btn-sm" onClick={make}>
                New link
              </button>
            </div>
          </div>
          <ol className="mt-4 list-decimal space-y-1 pl-5 text-sm text-ink-2">
            <li>On the TV (smart TV browser, Fire Stick or a laptop with HDMI) open this link once.</li>
            <li>Tap “Start display”. This turns on sound and full screen.</li>
            <li>Keep the TV volume on. The screen updates by itself every few seconds.</li>
          </ol>
        </>
      ) : (
        <button type="button" className="btn btn-ember mt-4" onClick={make}>
          Create TV link
        </button>
      )}
    </section>
  );
}

const PAD_FIELDS: [keyof RxPad, string][] = [
  ["footerNote", "Footer note"],
  ["timingEn", "Timing (use · between sessions)"],
  ["closedHi", "Closed day (Hindi)"],
];

/** Letterhead printed on every digital prescription, with a live preview. */
function RxPadSettings({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const [pad, setPad] = useState<RxPad>(data.rx_pad ?? ({ linesEn: [], linesHi: [] } as unknown as RxPad));
  const { busy, save } = useSave();
  const c = data.clinic;
  const sample = {
    id: "",
    number: "RX/26-27/0001",
    status: "final",
    version: 1,
    signedAt: new Date().toISOString(),
    pad,
    clinic: { nameEn: c.nameEn, nameHi: c.nameHi, addressEn: c.addressEn, appointmentPhone: c.appointmentPhone, doctorPhone: c.doctorPhone },
    doctorName: pad.doctorNameEn,
    patient: { name: "Sample Patient", uid: "DSP-00001", age: 45, gender: "male" },
    visit: { date: istNow().date, token: "C-01", service: "Consultation" },
    data: { complaints: "Low back pain radiating to left leg × 3 months", history: "", examination: "SLR +ve at 40° (L)", vitals: { BP: "130/84", Pulse: "78" }, diagnosis: "PIVD L4-L5", medicines: [{ name: "Tab. Pregabalin 75 mg", dose: "0-0-1", timing: "After food", duration: "15 days", instructions: "" }], investigations: [{ name: "MRI LS spine", department: null }], advice: "Avoid forward bending. Physiotherapy for 10 days.", followupDate: null, pharmacy: true },
  };
  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_1.1fr]">
      <form
        className="card grid content-start gap-4 p-5 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const clean = { ...pad, linesEn: pad.linesEn.map((l) => l.trim()).filter(Boolean), linesHi: pad.linesHi.map((l) => l.trim()).filter(Boolean) };
          if (await save(() => put("/settings/rx_pad", clean), "Prescription pad saved")) onSaved();
        }}
      >
        {PAD_FIELDS.map(([k, label]) => (
          <Field key={k} label={label}>
            <input className="input" value={(pad[k] as string) ?? ""} onChange={(e) => setPad({ ...pad, [k]: e.target.value })} />
          </Field>
        ))}
        <p className="text-sm text-muted sm:col-span-2">
          These lines are the same on every doctor's prescription. Each doctor's name, degrees, title and registration number come from their profile (Staff → Manage, or “My prescription letterhead”). Clinic name, address and phones come from Clinic info.
        </p>
        <button type="submit" className="btn btn-primary sm:col-span-2" disabled={busy}>
          Save prescription pad
        </button>
      </form>
      <div>
        <p className="label">Preview</p>
        <RxPaper doc={sample} />
      </div>
    </div>
  );
}

type RzState = { keyId: string; mode: "test" | "live" | "unknown" | null; hasSecret: boolean; hasWebhookSecret: boolean; source: "settings" | "env" | "none"; updatedAt: string | null; webhookUrl: string };

/** Razorpay keys, entered by the admin. Test keys (rzp_test_…) take no real money. */
function RazorpayKeys({ onSaved }: { onSaved: () => void }) {
  const { user } = useAuth();
  const toast = useToast();
  const st = useAsync(() => (user?.role === "admin" ? get<RzState>("/settings/razorpay") : Promise.resolve(null)), [user?.role]);
  const [f, setF] = useState({ keyId: "", keySecret: "", webhookSecret: "" });
  const [busy, setBusy] = useState(false);
  if (user?.role !== "admin") return null;
  if (!st.data) return <Skeleton className="h-40" />;
  const d = st.data;
  const keyId = f.keyId || d.keyId;
  const mode = keyId.startsWith("rzp_live_") ? "live" : keyId.startsWith("rzp_test_") ? "test" : null;
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      setF({ keyId: "", keySecret: "", webhookSecret: "" });
      st.reload();
      onSaved();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">Razorpay keys</h3>
          <p className="mt-0.5 text-sm text-muted">Razorpay Dashboard › Account &amp; Settings › API Keys. Use Test mode keys to try it without real money.</p>
        </div>
        {d.hasSecret ? (
          <span className={`chip ${d.mode === "live" ? "bg-sage text-white" : "bg-amber-soft text-amber"}`}>{d.mode === "live" ? "Live keys" : "Test keys"} · {d.source === "settings" ? "saved here" : "server secret"}</span>
        ) : (
          <span className="chip bg-paper-2 text-muted">Not set</span>
        )}
      </div>
      <form
        className="mt-4 grid gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => put("/settings/razorpay", { keyId: keyId.trim(), keySecret: f.keySecret.trim() || undefined, webhookSecret: f.webhookSecret.trim() || undefined }), "Razorpay keys saved and checked");
        }}
      >
        <Field label="Key ID" hint={mode ? `${mode === "test" ? "Test mode: no real money" : "Live mode: real payments"}` : "Starts with rzp_test_ or rzp_live_"}>
          <input className="input font-mono text-sm" autoComplete="off" spellCheck={false} placeholder={d.keyId || "rzp_test_…"} value={f.keyId} onChange={(e) => setF({ ...f, keyId: e.target.value.trim() })} />
        </Field>
        <Field label="Key Secret" hint={d.hasSecret ? "Saved. Leave empty to keep it." : "Shown once when you generate the key"}>
          <input className="input font-mono text-sm" type="password" autoComplete="new-password" placeholder={d.hasSecret ? "••••••••••••" : ""} value={f.keySecret} onChange={(e) => setF({ ...f, keySecret: e.target.value })} />
        </Field>
        <Field label="Webhook secret" hint={d.hasWebhookSecret ? "Saved. Leave empty to keep it." : "The secret you type when adding the webhook"}>
          <input className="input font-mono text-sm" type="password" autoComplete="new-password" placeholder={d.hasWebhookSecret ? "••••••••••••" : ""} value={f.webhookSecret} onChange={(e) => setF({ ...f, webhookSecret: e.target.value })} />
        </Field>
        <div className="flex flex-wrap gap-2 sm:col-span-3">
          <button type="submit" className="btn btn-primary" disabled={busy || !keyId || (!d.hasSecret && !f.keySecret)}>
            {busy ? "Checking with Razorpay…" : "Save keys"}
          </button>
          {d.hasSecret && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => post<{ ok: boolean; message: string }>("/settings/razorpay/test").then((r) => toast(r.message, r.ok ? "ok" : "error"))}>
              Test connection
            </button>
          )}
          {d.source === "settings" && (
            <button type="button" className="btn btn-ghost text-ember-deep" disabled={busy} onClick={() => confirm("Remove the saved Razorpay keys? Online payment stops until new keys are added.") && run(() => del("/settings/razorpay"), "Keys removed")}>
              Remove keys
            </button>
          )}
        </div>
      </form>
      <div className="mt-5 rounded-2xl bg-paper-2 p-4 text-sm">
        <p className="font-semibold">Webhook (so payments are confirmed even if the patient closes the page)</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-ink-2">
          <li>Razorpay Dashboard › Account &amp; Settings › Webhooks › Add new webhook.</li>
          <li>
            URL:{" "}
            <button type="button" className="num font-mono font-semibold underline" onClick={() => navigator.clipboard.writeText(d.webhookUrl).then(() => toast("Webhook URL copied"))}>
              {d.webhookUrl}
            </button>
          </li>
          <li>Secret: type any long password, and put the same here in “Webhook secret”.</li>
          <li>Events: payment.captured, order.paid, payment.failed.</li>
        </ol>
        <p className="mt-2 text-xs text-faint">Test card for Test mode: 4111 1111 1111 1111, any future expiry, any CVV. Test UPI ID: success@razorpay.</p>
      </div>
    </section>
  );
}
