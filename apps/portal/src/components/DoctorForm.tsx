/** Doctor profile fields: letterhead block, referral fee and what of the patient file they see. */
import { RECORD_SECTIONS, formatDateLong, istNow, type RecordAccess, type RecordSection } from "@dsp/shared";
import { Trash } from "@phosphor-icons/react";
import { useState } from "react";
import { del, get, post } from "../lib/api";
import { Field, Sheet, Skeleton, Toggle, useAsync, useToast } from "./ui";

export type DoctorInput = {
  nameHi: string;
  specialityEn: string;
  specialityHi: string;
  degreesEn: string;
  degreesHi: string;
  titleEn: string;
  titleHi: string;
  regNo: string;
  linesEn: string[];
  linesHi: string[];
  feeMode: "none" | "extra";
  fee: number | null;
  recordAccess: RecordAccess;
  isPrimary?: boolean;
};

export const EMPTY_DOCTOR: DoctorInput = {
  nameHi: "",
  specialityEn: "",
  specialityHi: "",
  degreesEn: "",
  degreesHi: "",
  titleEn: "",
  titleHi: "",
  regNo: "",
  linesEn: [],
  linesHi: [],
  feeMode: "none",
  fee: null,
  recordAccess: { scope: "all", hide: [] },
};

export function DoctorLetterhead({ d, set }: { d: DoctorInput; set: (d: DoctorInput) => void }) {
  const f = (k: keyof DoctorInput, label: string, ph = "") => (
    <Field label={label}>
      <input className="input" placeholder={ph} value={(d[k] as string) ?? ""} onChange={(e) => set({ ...d, [k]: e.target.value })} />
    </Field>
  );
  const lines = (k: "linesEn" | "linesHi", label: string) => (
    <Field label={label} className="sm:col-span-2" hint="Up to 4 lines, one per line">
      <textarea className="input min-h-16" value={d[k].join("\n")} onChange={(e) => set({ ...d, [k]: e.target.value.split("\n").slice(0, 4) })} />
    </Field>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {f("specialityEn", "Speciality", "e.g. Physiotherapy")}
      {f("specialityHi", "Speciality (Hindi)", "e.g. फ़िज़ियोथेरेपी")}
      {f("degreesEn", "Degrees", "e.g. BPT, MPT (Ortho)")}
      {f("degreesHi", "Degrees (Hindi, optional)")}
      {f("titleEn", "Title on prescription", "e.g. Consultant Physiotherapist")}
      {f("titleHi", "Title (Hindi, optional)")}
      {f("regNo", "Registration no.", "e.g. UKPC 1234")}
      {f("nameHi", "Name in Hindi (optional)", "e.g. डॉ. ...")}
      {lines("linesEn", "Extra letterhead lines (optional)")}
      {lines("linesHi", "Extra lines in Hindi (optional)")}
    </div>
  );
}

export function DoctorFeeAndAccess({ d, set }: { d: DoctorInput; set: (d: DoctorInput) => void }) {
  const hide = new Set(d.recordAccess.hide);
  return (
    <div className="space-y-5">
      <div>
        <span className="label">Fee when a patient is referred to this doctor</span>
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" aria-pressed={d.feeMode === "none"} onClick={() => set({ ...d, feeMode: "none", fee: null })} className={`rounded-2xl p-3 text-left ring-1 ${d.feeMode === "none" ? "bg-ink text-paper ring-ink" : "ring-rule hover:ring-ink"}`}>
            <span className="block font-semibold">Included in the OPD fee</span>
            <span className={`block text-sm ${d.feeMode === "none" ? "text-paper/65" : "text-muted"}`}>No extra charge on the bill</span>
          </button>
          <button type="button" aria-pressed={d.feeMode === "extra"} onClick={() => set({ ...d, feeMode: "extra", fee: d.fee ?? 300 })} className={`rounded-2xl p-3 text-left ring-1 ${d.feeMode === "extra" ? "bg-ink text-paper ring-ink" : "ring-rule hover:ring-ink"}`}>
            <span className="block font-semibold">Separate fee</span>
            <span className={`block text-sm ${d.feeMode === "extra" ? "text-paper/65" : "text-muted"}`}>Added to the same bill at checkout</span>
          </button>
        </div>
        {d.feeMode === "extra" && (
          <label className="mt-2 flex items-center gap-2">
            <span className="text-sm text-muted">Fee ₹</span>
            <input className="input num !w-32" inputMode="numeric" value={d.fee ?? ""} onChange={(e) => set({ ...d, fee: Number(e.target.value.replace(/\D/g, "")) || null })} />
            <span className="text-xs text-faint">The doctor can waive it for a patient.</span>
          </label>
        )}
      </div>
      <div>
        <span className="label">Which patients this doctor can open</span>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            [
              ["all", "All patients", "Can search any patient's file"],
              ["assigned", "Only patients sent to them", "Their own bookings and referrals"],
            ] as const
          ).map(([k, t, h]) => (
            <button key={k} type="button" aria-pressed={d.recordAccess.scope === k} onClick={() => set({ ...d, recordAccess: { ...d.recordAccess, scope: k } })} className={`rounded-2xl p-3 text-left ring-1 ${d.recordAccess.scope === k ? "bg-ink text-paper ring-ink" : "ring-rule hover:ring-ink"}`}>
              <span className="block font-semibold">{t}</span>
              <span className={`block text-sm ${d.recordAccess.scope === k ? "text-paper/65" : "text-muted"}`}>{h}</span>
            </button>
          ))}
        </div>
      </div>
      <div>
        <span className="label">Parts of the patient file they can see</span>
        <div className="divide-y divide-rule rounded-xl bg-paper-2 px-4">
          {(Object.keys(RECORD_SECTIONS) as RecordSection[]).map((s) => (
            <Toggle
              key={s}
              checked={!hide.has(s)}
              onChange={(v) => set({ ...d, recordAccess: { ...d.recordAccess, hide: v ? d.recordAccess.hide.filter((x) => x !== s) : [...d.recordAccess.hide, s] } })}
              label={RECORD_SECTIONS[s]}
            />
          ))}
        </div>
        <p className="mt-2 text-xs text-faint">Their own notes and prescriptions are always visible to them. Departments still see the prescriptions they work from.</p>
      </div>
    </div>
  );
}

type LeaveDay = { date: string; reason: string | null; bookings: number };

/**
 * A doctor's days off. Their OPD closes for online booking on those days
 * (staff are warned but can still book). Days that already have bookings can
 * be cleared in one go: each patient gets the cancellation WhatsApp.
 */
export function DoctorLeaveSheet({ doctorId, doctorName, onClose }: { doctorId: string; doctorName: string; onClose: () => void }) {
  const toast = useToast();
  const today = istNow().date;
  const list = useAsync(() => get<{ leave: LeaveDay[] }>(`/doctors/${doctorId}/leave`), [doctorId]);
  const [pick, setPick] = useState("");
  const [dates, setDates] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [affected, setAffected] = useState<{ date: string; bookings: number }[] | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const cancelDays = (days: string[]) =>
    run(async () => {
      let cancelled = 0;
      let whatsapp = 0;
      for (const date of days) {
        const r = await post<{ cancelled: number; whatsapp: number }>(`/doctors/${doctorId}/leave/${date}/cancel-bookings`);
        cancelled += r.cancelled;
        whatsapp += r.whatsapp;
      }
      toast(`${cancelled} booking${cancelled === 1 ? "" : "s"} cancelled · ${whatsapp} WhatsApp sent`);
      setAffected(null);
      list.reload();
    });

  if (affected) {
    const n = affected.reduce((a, b) => a + b.bookings, 0);
    return (
      <Sheet open onClose={() => setAffected(null)} title={`${n} booking${n === 1 ? "" : "s"} on these days`}>
        <div className="space-y-4">
          <ul className="space-y-1 text-sm">
            {affected.map((a) => (
              <li key={a.date}>
                <b>{formatDateLong(a.date, "en")}</b>: {a.bookings} booking{a.bookings === 1 ? "" : "s"}
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted">{doctorName} is on leave. Cancel these bookings and send each patient the cancellation message on WhatsApp, or keep them and call the patients yourself.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setAffected(null)}>
              Keep, I will call
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => cancelDays(affected.map((a) => a.date))}>
              {busy ? "Cancelling…" : "Cancel all and send WhatsApp"}
            </button>
          </div>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet open onClose={onClose} title={`Leave days · ${doctorName}`}>
      <div className="space-y-5">
        <p className="text-sm text-muted">On these days the doctor's OPD is closed for online booking. Reception is warned but can still book. X-ray and tests stay open.</p>
        <div>
          <span className="label">Add days off</span>
          <div className="flex gap-2">
            <input type="date" className="input num" min={today} value={pick} onChange={(e) => setPick(e.target.value)} />
            <button type="button" className="btn btn-ghost shrink-0" disabled={!pick || dates.includes(pick)} onClick={() => (setDates([...dates, pick].sort()), setPick(""))}>
              Add
            </button>
          </div>
          {dates.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {dates.map((d) => (
                <button key={d} type="button" className="chip bg-paper-2" onClick={() => setDates(dates.filter((x) => x !== d))} title="Remove">
                  {formatDateLong(d, "en")} ×
                </button>
              ))}
            </div>
          )}
          <input className="input mt-2" placeholder="Reason (optional), e.g. Conference" maxLength={80} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button
            type="button"
            className="btn btn-primary mt-3 w-full"
            disabled={busy || dates.length === 0}
            onClick={() =>
              run(async () => {
                const r = await post<{ affected: { date: string; bookings: number }[] }>(`/doctors/${doctorId}/leave`, { dates, reason: reason.trim() || undefined });
                toast(`${dates.length} leave day${dates.length === 1 ? "" : "s"} saved`);
                setDates([]);
                setReason("");
                list.reload();
                if (r.affected.length) setAffected(r.affected);
              })
            }
          >
            Save leave
          </button>
        </div>
        <div>
          <span className="label">Upcoming leave</span>
          {!list.data ? (
            <Skeleton className="h-16" />
          ) : list.data.leave.length === 0 ? (
            <p className="text-sm text-faint">No leave days</p>
          ) : (
            <ul className="divide-y divide-rule rounded-2xl ring-1 ring-rule">
              {list.data.leave.map((l) => (
                <li key={l.date} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                  <span>
                    <b>{formatDateLong(l.date, "en")}</b>
                    {l.reason ? <span className="text-muted"> · {l.reason}</span> : null}
                    {l.bookings > 0 && <span className="block text-xs text-amber">{l.bookings} booking{l.bookings === 1 ? "" : "s"} still on this day</span>}
                  </span>
                  <span className="flex gap-1.5">
                    {l.bookings > 0 && (
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setAffected([{ date: l.date, bookings: l.bookings }])}>
                        Cancel bookings
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={`Remove leave on ${l.date}`}
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await del(`/doctors/${doctorId}/leave/${l.date}`);
                          list.reload();
                        })
                      }
                    >
                      <Trash size={15} />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Sheet>
  );
}
