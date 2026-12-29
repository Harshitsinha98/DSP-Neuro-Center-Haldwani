import { DEPARTMENTS, STATUS_LABELS, formatDateLong, formatTime12, istNow, type AppointmentStatus } from "@dsp/shared";
import { CalendarCheck, CurrencyInr, FileText, Flask, Heartbeat, Note, Pill, Prescription, Receipt, Stethoscope } from "@phosphor-icons/react";
import { investigationLabel, type RxData } from "@dsp/ui";
import { motion } from "motion/react";
import { Fragment, useMemo, type ReactNode } from "react";
import type { Appointment } from "../lib/api";
import { TASK_TONE, type Task } from "../lib/workflow";
import { CATEGORIES, Thumbs, istDateOf, type Attachment, type Vitals } from "./records";

export type TimelineProfile = {
  patient: { id: string };
  visits: { id: string; appointment_id: string | null; date: string; complaints: string | null; diagnosis: string | null; prescription: string | null; advice: string | null; followup_date: string | null; created_at?: string }[];
  vitals: Vitals[];
  attachments: Attachment[];
  appointments: Appointment[];
  tasks?: (Task & { done_name?: string | null })[];
  bills?: { id: string; number: string; date: string; total: number; cash: number; upi: number; card: number; online?: number; discount: number; cancelled: number; created_at: string }[];
  prescriptions?: { id: string; number: string | null; appointment_id: string; signed_at: string | null; updated_at: string; data: RxData }[];
};

type Entry = { at: string; key: string; node: ReactNode };

const timeOf = (iso: string) => {
  const m = istNow(new Date(iso)).minutes;
  return formatTime12(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
};

function Row({ icon, tone, title, time, children }: { icon: ReactNode; tone: string; title: ReactNode; time?: string; children?: ReactNode }) {
  return (
    <li className="relative grid grid-cols-[2.25rem_1fr] gap-3">
      <span className={`relative z-10 grid size-9 place-items-center rounded-xl ${tone}`}>{icon}</span>
      <div className="min-w-0 pb-1">
        <p className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-semibold">{title}</span>
          {time && <span className="num text-xs text-faint">{time}</span>}
        </p>
        {children && <div className="mt-1 text-sm text-ink-2">{children}</div>}
      </div>
    </li>
  );
}

/**
 * Everything that happened to a patient, grouped by day: bookings, vitals,
 * doctor notes, every department test with its charge and report, pharmacy
 * bills and uploaded files.
 */
export default function Timeline({ profile, onOpenFile, limitDays }: { profile: TimelineProfile; onOpenFile: (a: Attachment) => void; limitDays?: number }) {
  const days = useMemo(() => {
    const map = new Map<string, { entries: Entry[]; total: number }>();
    const day = (d: string) => map.get(d) ?? map.set(d, { entries: [], total: 0 }).get(d)!;
    const pid = profile.patient.id;
    const tasks = profile.tasks ?? [];
    const filesByTask = new Map<string, Attachment[]>();
    for (const a of profile.attachments) if (a.task_id) filesByTask.set(a.task_id, [...(filesByTask.get(a.task_id) ?? []), a]);

    for (const a of profile.appointments) {
      if (a.status === "cancelled") continue;
      day(a.date).entries.push({
        at: `${a.date}T${a.slot_start}`,
        key: `ap-${a.id}`,
        node: (
          <Row icon={<CalendarCheck size={18} />} tone="bg-paper-2 text-ink-2" title={`${a.service_name_en} · ${a.token}`} time={formatTime12(a.slot_start)}>
            <span className="chip bg-paper-2 text-muted">{STATUS_LABELS[a.status as AppointmentStatus]?.en ?? a.status}</span>
            {a.complaint && <span className="ml-2">{a.complaint}</span>}
          </Row>
        ),
      });
    }
    for (const v of profile.vitals) {
      day(istDateOf(v.recorded_at)).entries.push({
        at: v.recorded_at,
        key: `vt-${v.id}`,
        node: (
          <Row icon={<Heartbeat size={18} />} tone="bg-ember-soft text-ember-deep" title="Vitals" time={timeOf(v.recorded_at)}>
            <span className="num flex flex-wrap gap-x-4 gap-y-1">
              {v.bp_systolic != null && <span>BP <b>{v.bp_systolic}/{v.bp_diastolic ?? "–"}</b></span>}
              {v.pulse != null && <span>Pulse <b>{v.pulse}</b></span>}
              {v.spo2 != null && <span>SpO₂ <b>{v.spo2}%</b></span>}
              {v.temperature_f != null && <span>Temp <b>{v.temperature_f}°F</b></span>}
              {v.weight_kg != null && <span>Wt <b>{v.weight_kg} kg</b></span>}
              {v.weight_kg != null && v.height_cm != null && <span>BMI <b>{(v.weight_kg / (v.height_cm / 100) ** 2).toFixed(1)}</b></span>}
              {v.sugar_mgdl != null && <span>Sugar <b>{v.sugar_mgdl}</b></span>}
            </span>
            {v.notes && <span className="mt-1 block text-muted">{v.notes}</span>}
          </Row>
        ),
      });
    }
    const rxByAppt = new Set((profile.prescriptions ?? []).map((r) => r.appointment_id));
    for (const r of profile.prescriptions ?? []) {
      const at = r.signed_at ?? r.updated_at;
      day(istDateOf(at)).entries.push({
        at,
        key: `rx-${r.id}`,
        node: (
          <Row
            icon={<Prescription size={18} weight="fill" />}
            tone="bg-[#2b3f6c] text-white"
            title={
              <a href={`/rx/${r.id}`} target="_blank" rel="noopener" className="hover:underline">
                Prescription {r.number}
              </a>
            }
            time={timeOf(at)}
          >
            {r.data.diagnosis && (
              <p>
                <b>Diagnosis:</b> {r.data.diagnosis}
              </p>
            )}
            {r.data.medicines.length > 0 && <p>{r.data.medicines.map((m) => `${m.name}${m.dose ? ` ${m.dose}` : ""}`).join(" · ")}</p>}
            {r.data.investigations.length > 0 && <p className="text-muted">Tests: {r.data.investigations.map(investigationLabel).join(", ")}</p>}
            <a href={`/rx/${r.id}`} target="_blank" rel="noopener" className="mt-1 inline-block text-xs font-semibold text-ember hover:underline">
              View / print
            </a>
          </Row>
        ),
      });
    }
    for (const v of profile.visits) {
      if (!v.complaints && !v.diagnosis && !v.prescription && !v.advice && !v.followup_date) continue;
      day(v.date).entries.push({
        at: v.created_at ?? `${v.date}T12:00`,
        key: `vs-${v.id}`,
        node: (
          <Row icon={<Stethoscope size={18} />} tone="bg-ink text-paper" title="Doctor's note" time={v.created_at ? timeOf(v.created_at) : undefined}>
            {v.complaints && <p>{v.complaints}</p>}
            {v.diagnosis && (
              <p>
                <b>Diagnosis:</b> {v.diagnosis}
              </p>
            )}
            {v.prescription && !(v.appointment_id && rxByAppt.has(v.appointment_id)) && <p className="whitespace-pre-wrap">{v.prescription}</p>}
            {v.advice && <p className="text-muted">{v.advice}</p>}
            {v.followup_date && <p className="chip mt-1 bg-sage-soft text-sage">Follow-up {formatDateLong(v.followup_date, "en")}</p>}
          </Row>
        ),
      });
    }
    for (const t of tasks) {
      if (t.kind === "vitals" || t.status === "cancelled") continue;
      const d = day(istDateOf(t.created_at));
      if (t.amount != null) d.total += t.amount;
      const files = filesByTask.get(t.id) ?? [];
      const Icon = t.kind === "pharmacy" ? Pill : t.kind === "note" ? Note : Flask;
      d.entries.push({
        at: t.done_at ?? t.created_at,
        key: `tk-${t.id}`,
        node: (
          <Row
            icon={<Icon size={18} />}
            tone={t.kind === "pharmacy" ? "bg-amber-soft text-amber" : t.kind === "note" ? "bg-violet-soft text-violet" : "bg-sky-soft text-sky"}
            title={
              <span className="flex flex-wrap items-center gap-2">
                {t.kind === "note" ? "Note for reception" : DEPARTMENTS[t.department]?.en ?? t.department}
                <span className={`chip ${TASK_TONE[t.status]}`}>{t.status.replaceAll("_", " ")}</span>
                {t.amount != null && (
                  <span className="num chip bg-ink text-paper">
                    <CurrencyInr size={11} weight="bold" />
                    {t.amount.toLocaleString("en-IN")}
                  </span>
                )}
              </span>
            }
            time={timeOf(t.done_at ?? t.created_at)}
          >
            {t.instructions && <p>{t.instructions}</p>}
            {(t.done_name || t.result_note) && (
              <p className="text-muted">
                {t.done_name ? `by ${t.done_name}` : ""}
                {t.result_note ? ` · ${t.result_note}` : ""}
              </p>
            )}
            {files.length > 0 && (
              <div className="mt-2">
                <Thumbs patientId={pid} files={files} onOpen={onOpenFile} />
              </div>
            )}
          </Row>
        ),
      });
    }
    for (const b of profile.bills ?? []) {
      day(b.date).entries.push({
        at: b.created_at,
        key: `bl-${b.id}`,
        node: (
          <Row
            icon={<Receipt size={18} />}
            tone="bg-sage-soft text-sage"
            title={
              <a href={`/receipt/${b.id}`} target="_blank" rel="noopener" className="hover:underline">
                Bill {b.number} · ₹{b.total.toLocaleString("en-IN")}
                {b.cancelled ? " (cancelled)" : ""}
              </a>
            }
            time={timeOf(b.created_at)}
          >
            <p className="num text-muted">{[b.online && `Paid online ₹${b.online}`, b.cash && `Cash ₹${b.cash}`, b.upi && `UPI ₹${b.upi}`, b.card && `Card ₹${b.card}`, b.discount && `Discount ₹${b.discount}`].filter(Boolean).join(" · ")}</p>
          </Row>
        ),
      });
    }
    const loose = profile.attachments.filter((a) => !a.task_id);
    const looseByDay = new Map<string, Attachment[]>();
    for (const a of loose) looseByDay.set(istDateOf(a.created_at), [...(looseByDay.get(istDateOf(a.created_at)) ?? []), a]);
    for (const [d, files] of looseByDay) {
      day(d).entries.push({
        at: files[files.length - 1]!.created_at,
        key: `fl-${d}`,
        node: (
          <Row icon={<FileText size={18} />} tone="bg-paper-2 text-ink-2" title={`${files.length} file${files.length > 1 ? "s" : ""} added`}>
            <p className="mb-2 text-muted">{[...new Set(files.map((f) => CATEGORIES[f.category] ?? f.category))].join(", ")}</p>
            <Thumbs patientId={pid} files={files} onOpen={onOpenFile} />
          </Row>
        ),
      });
    }
    const list = [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([date, v]) => ({ date, total: v.total, entries: v.entries.sort((x, y) => (x.at < y.at ? -1 : 1)) }));
    return limitDays ? list.slice(0, limitDays) : list;
  }, [profile, onOpenFile, limitDays]);

  if (days.length === 0) return <p className="text-sm text-faint">Nothing in the record yet.</p>;
  const today = istNow().date;

  return (
    <ol className="space-y-8">
      {days.map((d, i) => (
        <motion.li key={d.date} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 6) * 0.04 }}>
          <div className="sticky top-14 z-10 -mx-1 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-paper/90 px-1 py-1.5 backdrop-blur md:top-0">
            <p className="flex items-center gap-2">
              <span className="display text-xl">{d.date === today ? "Today" : formatDateLong(d.date, "en")}</span>
              {d.date === today && <span className="text-sm text-muted">{formatDateLong(d.date, "en")}</span>}
            </p>
            {d.total > 0 && (
              <span className="num chip bg-ink text-paper">
                Charges ₹{d.total.toLocaleString("en-IN")}
              </span>
            )}
          </div>
          <ul className="relative space-y-4 before:absolute before:top-2 before:bottom-2 before:left-[1.1rem] before:w-px before:bg-rule">
            {d.entries.map((e) => (
              <Fragment key={e.key}>{e.node}</Fragment>
            ))}
          </ul>
        </motion.li>
      ))}
    </ol>
  );
}
