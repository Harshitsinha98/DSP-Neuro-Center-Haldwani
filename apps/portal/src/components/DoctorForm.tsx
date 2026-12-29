/** Doctor profile fields: letterhead block, referral fee and what of the patient file they see. */
import { RECORD_SECTIONS, type RecordAccess, type RecordSection } from "@dsp/shared";
import { Field, Toggle } from "./ui";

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
