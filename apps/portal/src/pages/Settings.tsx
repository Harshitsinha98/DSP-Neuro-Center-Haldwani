import { DEPARTMENTS, LAB_DEPARTMENTS, formatDateLong, istNow, weekdayName, type Department, type Session, type SlotRules, type WeeklySchedule } from "@dsp/shared";
import { MagnifyingGlass, Plus, Trash } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useState } from "react";
import { Field, PageHead, Sheet, Skeleton, Toggle, useAsync, useDialog, useToast } from "../components/ui";
import { del, get, post, put, type Service } from "../lib/api";
import { useAuth } from "../lib/auth";
import WhatsAppSettings from "./WhatsAppSettings";
import { RxPaper, type RxPad } from "@dsp/ui";
import { TEST_CATS, loadTests, searchTests, type LabTest } from "../components/TestPicker";
import { UpiQr } from "../components/QrCollect";

type AllSettings = {
  clinic: Record<string, any>;
  schedule: WeeklySchedule;
  slot_rules: SlotRules;
  display: { showFees: boolean; onlinePayment?: boolean };
  rx_pad: RxPad | null;
  razorpayReady: boolean;
  siteUrl?: string;
  reminders: Record<string, any>;
  lotus: LotusSettings | null;
  payments: { upiId: string; upiName: string; razorpayQr: boolean; lotusUpiId?: string; lotusUpiName?: string; dakshUpiId?: string; dakshUpiName?: string };
  billing?: BillingRules;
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
  ["tests", "Tests & rates"],
  ["payments", "Payments"],
  ["billing", "Billing rules"],
  ["lotus", "Lotus Diagnostic"],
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
          {tab === "tests" && <TestsSettings />}
          {tab === "payments" && <PaymentSettings data={s.data} onSaved={s.reload} />}
          {tab === "billing" && <BillingRulesForm data={s.data} onSaved={s.reload} />}
          {tab === "lotus" && <LotusSettingsForm data={s.data} onSaved={s.reload} />}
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
  // A closed day that still has bookings: cancel them all with WhatsApp, or keep and call.
  const [withBookings, setWithBookings] = useState<{ date: string; n: number } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  return (
    <div className="grid gap-6 lg:grid-cols-[22rem_1fr]">
      <Sheet open={!!withBookings} onClose={() => setWithBookings(null)} title={withBookings ? `${withBookings.n} booking${withBookings.n === 1 ? "" : "s"} on this day` : ""}>
        {withBookings && (
          <div className="space-y-4">
            <p className="text-sm text-muted">
              The clinic is now closed on <b>{formatDateLong(withBookings.date, "en")}</b>. Cancel these bookings and send each patient the cancellation message on WhatsApp, or keep them and call the patients yourself.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setWithBookings(null)}>
                Keep, I will call
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={cancelling}
                onClick={async () => {
                  setCancelling(true);
                  try {
                    const r = await post<{ cancelled: number; whatsapp: number }>(`/settings/closures/${withBookings.date}/cancel-bookings`);
                    toast(`${r.cancelled} booking${r.cancelled === 1 ? "" : "s"} cancelled · ${r.whatsapp} WhatsApp sent`);
                    setWithBookings(null);
                  } catch (err) {
                    toast(err instanceof Error ? err.message : String(err), "error");
                  } finally {
                    setCancelling(false);
                  }
                }}
              >
                {cancelling ? "Cancelling…" : "Cancel all and send WhatsApp"}
              </button>
            </div>
          </div>
        )}
      </Sheet>
      <form
        className="card h-fit space-y-4 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const r = await post<{ affectedBookings: number }>("/settings/closures", { date, reason });
            toast("Holiday added");
            if (r.affectedBookings) setWithBookings({ date, n: r.affectedBookings });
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
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-ember-soft px-4 py-3 sm:col-span-2">
        <span className="text-sm">
          <b>Booking QR poster</b> · patients scan it to book a token (A4 / A5 / table card / sticker)
        </span>
        <a href="/booking-qr" target="_blank" rel="noopener" className="btn btn-primary btn-sm">
          Open & print
        </a>
      </div>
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
  const dialog = useDialog();
  const toast = useToast();
  const tv = useAsync(() => get<{ key: string | null }>("/settings/tv"), []);
  const link = tv.data?.key ? `${location.origin}/tv?k=${tv.data.key}` : null;
  const make = async () => {
    if (link && !(await dialog.confirm({ title: "Create a new TV link?", body: "Any TV using the old link will stop showing tokens.", confirm: "New link" }))) return;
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
    bookUrl: data.siteUrl ? `${data.siteUrl}/book?service=consultation` : null,
    data: { complaints: "Low back pain radiating to left leg × 3 months", history: "", examination: "SLR +ve at 40° (L)", vitals: { BP: "130/84", Pulse: "78", Wt: "72 kg", Ht: "170 cm", BMI: "24.9" }, diagnosis: "PIVD L4-L5", medicines: [{ name: "Tab. Pregabalin 75 mg", dose: "0-0-1", timing: "After food", duration: "15 days", instructions: "" }], investigations: [{ name: "MRI LS spine", department: null }], advice: "Avoid forward bending. Physiotherapy for 10 days.", followupDate: null, pharmacy: true },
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
        <div className="sm:col-span-2">
          <Toggle checked={pad.bookingQr !== false} onChange={(v) => setPad({ ...pad, bookingQr: v })} label="“Scan to book” QR on the prescription" hint="A small QR at the bottom of the left column. Patients scan it to book their next visit." />
        </div>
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
  const dialog = useDialog();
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
            <button type="button" className="btn btn-ghost text-ember-deep" disabled={busy} onClick={async () => (await dialog.confirm({ title: "Remove the Razorpay keys?", body: "Online payment stops until new keys are added.", confirm: "Remove keys", danger: true })) && run(() => del("/settings/razorpay"), "Keys removed")}>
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

// ─── Tests & rates ──────────────────────────────────────────────────────────

const CAT_DEPT: Record<LabTest["category"], Department> = { blood: "pathology", xray: "xray", ct: "ct", mri: "mri", usg: "usg", neuro: "neuro" };

function TestsSettings() {
  const list = useAsync(() => get<{ tests: LabTest[] }>("/tests?all=1"), []);
  const [cat, setCat] = useState<LabTest["category"]>("blood");
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<LabTest | "new" | null>(null);
  const all = list.data?.tests ?? [];
  const shown = q.trim().length >= 2 ? searchTests(all, q, null, 100) : all.filter((t) => t.category === cat);
  const noRate = all.filter((t) => t.active && t.rate == null).length;
  return (
    <div className="max-w-4xl space-y-4">
      <div className="card p-5">
        <p className="text-sm text-muted">
          The list doctors pick from on the prescription. A fixed rate fills the amount for the technician; leave it blank and they enter it (the last amount is suggested next time). GST is 0% for diagnostic services unless your CA says otherwise.
          {noRate > 0 && <b className="text-ink"> {noRate} tests have no fixed rate yet.</b>}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {TEST_CATS.map((c) => (
            <button key={c.key} type="button" onClick={() => (setCat(c.key), setQ(""))} aria-pressed={!q && cat === c.key} className={`chip !px-3 !py-1.5 ${!q && cat === c.key ? "bg-ink text-paper" : "bg-paper-2 text-ink-2"}`}>
              {c.label} <span className="opacity-60">{all.filter((t) => t.category === c.key).length}</span>
            </button>
          ))}
          <div className="relative ml-auto w-full sm:w-64">
            <MagnifyingGlass size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
            <input className="input !min-h-10 !pl-9" placeholder="Search all tests" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setEdit("new")}>
            <Plus size={14} /> Add test
          </button>
        </div>
      </div>
      {!list.data ? (
        <Skeleton className="h-96" />
      ) : (
        <ul className="card divide-y divide-rule">
          {shown.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => setEdit(t)} className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-paper-2 ${t.active ? "" : "opacity-50"}`}>
                <span className="min-w-0">
                  <span className={`block truncate ${t.main ? "font-semibold" : ""}`}>{t.name}</span>
                  <span className="block text-xs text-muted">
                    {[DEPARTMENTS[t.department]?.en, t.sided && "asks Rt/Lt", t.main && "shown first", t.addon && "add-on", t.gstRate ? `GST ${t.gstRate}%` : null, !t.active && "hidden"].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className="num shrink-0 text-right text-sm">
                  {t.rate != null ? <b>₹{t.rate.toLocaleString("en-IN")}</b> : <span className="text-faint">no rate{t.suggested != null ? ` · last ₹${t.suggested}` : ""}</span>}
                </span>
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="px-4 py-6 text-center text-sm text-faint">No tests found</li>}
        </ul>
      )}
      {edit && (
        <TestSheet
          test={edit === "new" ? null : edit}
          defaultCat={cat}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            list.reload();
            loadTests(true).catch(() => {});
          }}
        />
      )}
    </div>
  );
}

function TestSheet({ test, defaultCat, onClose, onSaved }: { test: LabTest | null; defaultCat: LabTest["category"]; onClose: () => void; onSaved: () => void }) {
  const [t, setT] = useState({
    name: test?.name ?? "",
    category: test?.category ?? defaultCat,
    department: test?.department ?? CAT_DEPT[defaultCat],
    rate: test?.rate != null ? String(test.rate) : "",
    gstRate: test?.gstRate ?? 0,
    sac: test?.sac ?? "9993",
    sided: test?.sided ?? false,
    main: test?.main ?? false,
    addon: test?.addon ?? false,
    sortOrder: test?.sortOrder ?? 1000,
    active: test?.active ?? true,
  });
  const { busy, save } = useSave();
  const body = { ...t, rate: t.rate === "" ? null : Number(t.rate) };
  return (
    <Sheet open onClose={onClose} title={test ? "Edit test" : "Add test"}>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await save(() => (test ? put(`/tests/${test.id}`, body) : post("/tests", body)), test ? "Test saved" : "Test added")) onSaved();
        }}
      >
        <Field label="Name" className="sm:col-span-2">
          <input className="input" value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} required minLength={2} />
        </Field>
        <Field label="Group">
          <select className="input" value={t.category} onChange={(e) => setT({ ...t, category: e.target.value as LabTest["category"], department: CAT_DEPT[e.target.value as LabTest["category"]] })}>
            {TEST_CATS.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Done by (department)">
          <select className="input" value={t.department} onChange={(e) => setT({ ...t, department: e.target.value as Department })}>
            {LAB_DEPARTMENTS.map((d) => (
              <option key={d} value={d}>
                {DEPARTMENTS[d].en}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Rate (₹)" hint="Blank = technician enters it">
          <input className="input num" inputMode="numeric" value={t.rate} onChange={(e) => setT({ ...t, rate: e.target.value.replace(/\D/g, "").slice(0, 7) })} />
        </Field>
        <Field label="GST %" hint="Diagnostic services are usually 0%">
          <select className="input" value={t.gstRate} onChange={(e) => setT({ ...t, gstRate: Number(e.target.value) })}>
            {[0, 5, 12, 18].map((r) => (
              <option key={r} value={r}>
                {r}%
              </option>
            ))}
          </select>
        </Field>
        <Field label="SAC code">
          <input className="input num" value={t.sac} onChange={(e) => setT({ ...t, sac: e.target.value.replace(/\D/g, "").slice(0, 8) })} />
        </Field>
        <Field label="Order in list" hint="Smaller comes first">
          <input className="input num" inputMode="numeric" value={t.sortOrder} onChange={(e) => setT({ ...t, sortOrder: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
        </Field>
        <div className="sm:col-span-2">
          <Toggle checked={t.sided} onChange={(v) => setT({ ...t, sided: v })} label="Ask Rt / Lt / Both" hint="For a knee, shoulder, wrist…" />
          <Toggle checked={t.main} onChange={(v) => setT({ ...t, main: v })} label="Main test" hint="Shown first in search" />
          <Toggle checked={t.addon} onChange={(v) => setT({ ...t, addon: v })} label="Add-on" hint="Added to another test, like MRI contrast" />
          <Toggle checked={t.active} onChange={(v) => setT({ ...t, active: v })} label="In use" hint="Turn off to hide it from doctors" />
        </div>
        <button type="submit" className="btn btn-primary sm:col-span-2" disabled={busy || t.name.trim().length < 2}>
          {busy ? "Saving…" : "Save"}
        </button>
      </form>
    </Sheet>
  );
}

// ─── Payments ───────────────────────────────────────────────────────────────

function PaymentSettings({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const [p, setP] = useState({ lotusUpiId: "", lotusUpiName: "", dakshUpiId: "", dakshUpiName: "", ...data.payments });
  const { busy, save } = useSave();
  const { user } = useAuth();
  // UPI IDs move money: only the admin can change them.
  const admin = user?.role === "admin";
  const preview = p.upiId && /^[\w.-]{2,256}@[a-zA-Z]{2,64}$/.test(p.upiId) ? `upi://pay?pa=${encodeURIComponent(p.upiId)}&pn=${encodeURIComponent(p.upiName)}&am=1.00&cu=INR&tn=Test` : null;
  return (
    <form
      className="grid max-w-3xl gap-4 lg:grid-cols-[1fr_16rem]"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await save(() => put("/settings/payments", p), "Payment settings saved")) onSaved();
      }}
    >
      <div className="card space-y-4 p-5">
        <div>
          <h3 className="font-semibold">Clinic's own UPI QR (no fee)</h3>
          <p className="mt-1 text-sm text-muted">Reception and pharmacy show a QR with the exact amount. Money goes straight to the clinic's bank account. Staff tap “Received” when the soundbox or bank app shows it.</p>
        </div>
        <Field label="Clinic UPI ID" hint="From your bank or PhonePe/Paytm business app, e.g. dspneuro@okhdfcbank">
          <input className="input" value={p.upiId} onChange={(e) => setP({ ...p, upiId: e.target.value.trim() })} placeholder="name@bank" />
        </Field>
        <Field label="Name shown in the UPI app">
          <input className="input" value={p.upiName} onChange={(e) => setP({ ...p, upiName: e.target.value })} />
        </Field>
        <div className="border-t border-rule pt-4">
          <h3 className="font-semibold">Razorpay QR (confirms by itself)</h3>
          <p className="mt-1 text-sm text-muted">A one-time QR for the exact amount; the screen moves on by itself when the patient pays. Razorpay's fee applies (about 2%). Needs Razorpay keys (Services & fees tab) and the QR Codes feature turned on by Razorpay support.</p>
          <Toggle checked={p.razorpayQr} onChange={(v) => setP({ ...p, razorpayQr: v })} label="Offer Razorpay QR at the counter" hint={data.razorpayReady ? "Razorpay keys are saved" : "Add Razorpay keys first"} />
        </div>
        <div className="border-t border-rule pt-4">
          <h3 className="font-semibold">Daksh Medical Store and Lotus Diagnostic</h3>
          <p className="mt-1 text-sm text-muted">Each has its own GSTIN and bank account. The pharmacy counter QR pays Daksh's UPI ID when set (else the clinic's). Reception collects one payment for the whole visit into the clinic's account; see Reports → Firm settlement for what to transfer.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Daksh Medical Store UPI ID" hint="Empty = pharmacy QR uses the clinic's UPI ID">
            <input className="input" value={p.dakshUpiId} onChange={(e) => setP({ ...p, dakshUpiId: e.target.value.trim() })} placeholder="name@bank" />
          </Field>
          <Field label="Name shown (Daksh)">
            <input className="input" value={p.dakshUpiName} onChange={(e) => setP({ ...p, dakshUpiName: e.target.value })} placeholder="Daksh Medical Store" />
          </Field>
          <Field label="Lotus Diagnostic UPI ID" hint="For your records and settlement; visit bills are paid to the clinic">
            <input className="input" value={p.lotusUpiId} onChange={(e) => setP({ ...p, lotusUpiId: e.target.value.trim() })} placeholder="name@bank" />
          </Field>
          <Field label="Name shown (Lotus)">
            <input className="input" value={p.lotusUpiName} onChange={(e) => setP({ ...p, lotusUpiName: e.target.value })} placeholder="Lotus Diagnostic" />
          </Field>
        </div>
        {!admin && <p className="text-sm text-muted">Only the admin can change payment settings.</p>}
        <button type="submit" className="btn btn-primary w-full" disabled={busy || !admin}>
          Save payment settings
        </button>
      </div>
      <div className="card p-5 text-center">
        <p className="label">Test QR for ₹1</p>
        {preview ? (
          <>
            <UpiQr url={preview} size={200} />
            <p className="mt-2 text-xs text-muted">Scan with your phone to check the UPI ID before saving. Pay ₹1 to confirm the money reaches the right account.</p>
          </>
        ) : (
          <p className="py-10 text-sm text-faint">Enter a UPI ID to see a test QR</p>
        )}
      </div>
    </form>
  );
}

// ─── Billing rules ──────────────────────────────────────────────────────────

type BillingRules = { discountCapPct: number; pharmacyDiscountCapPct: number; requireUtr: boolean; returnDays: number };

function BillingRulesForm({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const [b, setB] = useState<BillingRules>(data.billing ?? { discountCapPct: 10, pharmacyDiscountCapPct: 20, requireUtr: true, returnDays: 7 });
  const { busy, save } = useSave();
  const { user } = useAuth();
  const admin = user?.role === "admin";
  const num = (k: keyof BillingRules, max: number) => (e: { target: { value: string } }) => setB({ ...b, [k]: Math.min(max, Number(e.target.value.replace(/\D/g, "")) || 0) });
  return (
    <form
      className="card max-w-xl space-y-4 p-5"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await save(() => put("/settings/billing", b), "Billing rules saved")) onSaved();
      }}
    >
      <p className="text-sm text-muted">Money rules for reception and the pharmacy. The admin is not limited by the discount caps.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Visit bill discount cap (%)" hint="Of the clinic + test charges; medicines are not discounted on the visit bill">
          <input className="input num" inputMode="numeric" value={b.discountCapPct} onChange={num("discountCapPct", 100)} />
        </Field>
        <Field label="Pharmacy discount cap (%)" hint="Per pharmacy bill">
          <input className="input num" inputMode="numeric" value={b.pharmacyDiscountCapPct} onChange={num("pharmacyDiscountCapPct", 100)} />
        </Field>
        <Field label="Medicine returns allowed for (days)" hint="After the sale date">
          <input className="input num" inputMode="numeric" value={b.returnDays} onChange={num("returnDays", 90)} />
        </Field>
      </div>
      <Toggle checked={b.requireUtr} onChange={(v) => setB({ ...b, requireUtr: v })} label="Ask for the UPI UTR / card slip number" hint="UPI and card payments need a reference (at least the last 6 digits of the UTR). A UTR can be used only once." />
      {!admin && <p className="text-sm text-muted">Only the admin can change billing rules.</p>}
      <button type="submit" className="btn btn-primary w-full" disabled={busy || !admin}>
        Save billing rules
      </button>
    </form>
  );
}

// ─── Lotus Diagnostic ───────────────────────────────────────────────────────

type LotusSettings = { name: string; tagline: string; address: string; phone: string; phone2: string; gstin: string; stateCode: string; stateName: string; terms: string };

function LotusSettingsForm({ data, onSaved }: { data: AllSettings; onSaved: () => void }) {
  const base: LotusSettings = data.lotus ?? { name: "Lotus Diagnostic", tagline: "", address: "", phone: "", phone2: "", gstin: "", stateCode: "05", stateName: "Uttarakhand", terms: "" };
  const [l, setL] = useState({ ...base, phone: String(base.phone).replace(/^91/, ""), phone2: String(base.phone2).replace(/^91/, "") });
  const { busy, save } = useSave();
  const set = (k: keyof LotusSettings, v: string) => setL({ ...l, [k]: v });
  const withCc = (n: string) => (n.replace(/\D/g, "").length === 10 ? `91${n.replace(/\D/g, "")}` : n.replace(/\D/g, ""));
  return (
    <form
      className="card grid max-w-3xl gap-4 p-5 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await save(() => put("/settings/lotus", { ...l, phone: withCc(l.phone), phone2: withCc(l.phone2) }), "Lotus Diagnostic details saved")) onSaved();
      }}
    >
      <p className="text-sm text-muted sm:col-span-2">Printed on the Lotus Diagnostic bill for tests. With no GSTIN, or all tests at 0% GST, the bill prints as a “Bill of Supply”; with GST it prints as a “Tax Invoice”.</p>
      <Field label="Name">
        <input className="input" value={l.name} onChange={(e) => set("name", e.target.value)} />
      </Field>
      <Field label="Line under the name">
        <input className="input" value={l.tagline} onChange={(e) => set("tagline", e.target.value)} />
      </Field>
      <Field label="Address" className="sm:col-span-2">
        <input className="input" value={l.address} onChange={(e) => set("address", e.target.value)} />
      </Field>
      <Field label="Phone">
        <input className="input num" value={l.phone} onChange={(e) => set("phone", e.target.value)} />
      </Field>
      <Field label="Phone 2">
        <input className="input num" value={l.phone2} onChange={(e) => set("phone2", e.target.value)} />
      </Field>
      <Field label="GSTIN" hint="Leave blank if not registered">
        <input className="input num uppercase" value={l.gstin} maxLength={15} onChange={(e) => set("gstin", e.target.value.toUpperCase().replace(/\s/g, ""))} placeholder="05ABCDE1234F1Z5" />
      </Field>
      <div className="grid grid-cols-[5rem_1fr] gap-2">
        <Field label="State code">
          <input className="input num" value={l.stateCode} maxLength={2} onChange={(e) => set("stateCode", e.target.value.replace(/\D/g, ""))} />
        </Field>
        <Field label="State">
          <input className="input" value={l.stateName} onChange={(e) => set("stateName", e.target.value)} />
        </Field>
      </div>
      <Field label="Note at the bottom of the bill" className="sm:col-span-2">
        <textarea className="input min-h-20" value={l.terms} onChange={(e) => set("terms", e.target.value)} maxLength={400} />
      </Field>
      <button type="submit" className="btn btn-primary sm:col-span-2" disabled={busy}>
        Save Lotus Diagnostic details
      </button>
    </form>
  );
}
