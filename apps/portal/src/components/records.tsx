import { istNow } from "@dsp/shared";
import { Camera, CaretLeft, CaretRight, FilePdf, UploadSimple, WhatsappLogo, X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useRef, useState } from "react";
import { api, post } from "../lib/api";
import { formatBytes, prepareUpload } from "../lib/image";
import { useToast } from "./ui";

export const CATEGORIES: Record<string, string> = {
  xray: "X-ray",
  ncv_emg_eeg: "NCV / EMG / EEG",
  mri_ct: "MRI / CT",
  lab: "Lab report",
  prescription: "Prescription",
  receipt: "Pharmacy receipt",
  photo: "Clinical photo",
  other: "Other",
};

export type Attachment = { id: string; visit_id: string | null; task_id?: string | null; category: string; content_type: string; size_bytes: number; caption: string | null; taken_on: string | null; created_at: string; archived?: number; shared_at?: string | null };
export type Vitals = { id: string; recorded_at: string; bp_systolic: number | null; bp_diastolic: number | null; pulse: number | null; spo2: number | null; temperature_f: number | null; weight_kg: number | null; height_cm: number | null; sugar_mgdl: number | null; notes: string | null };

export const fileUrl = (patientId: string, a: Pick<Attachment, "id">) => `/api/patients/${patientId}/attachments/${a.id}/file`;
export const isImage = (a: Pick<Attachment, "content_type">) => a.content_type.startsWith("image/") && a.content_type !== "image/heic";
export const istDateOf = (iso: string) => istNow(new Date(iso)).date;

/**
 * Share a report with the patient on WhatsApp: makes (or reuses) a private
 * link that works for 90 days and opens WhatsApp with a short message.
 * The WhatsApp tab is opened before the request so phones don't block it.
 */
export async function shareOnWhatsApp(attachmentId: string) {
  const w = window.open("", "_blank");
  try {
    const r = await post<{ url: string; waUrl: string; phone: string | null }>(`/attachments/${attachmentId}/share`);
    if (w) w.location.href = r.waUrl;
    else window.location.href = r.waUrl;
    navigator.clipboard?.writeText(r.url).catch(() => {});
    return r;
  } catch (err) {
    w?.close();
    throw err;
  }
}

export function ShareButton({ attachmentId, className = "btn btn-ghost btn-sm" }: { attachmentId: string; className?: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      disabled={busy}
      title="Send this report to the patient on WhatsApp"
      onClick={async (e) => {
        e.stopPropagation();
        setBusy(true);
        try {
          await shareOnWhatsApp(attachmentId);
          toast("Link copied. WhatsApp opened with the message.");
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <WhatsappLogo size={15} /> {busy ? "…" : "Share"}
    </button>
  );
}

const FIELDS: [string, string, string][] = [
  ["bpSystolic", "BP systolic", "120"],
  ["bpDiastolic", "BP diastolic", "80"],
  ["pulse", "Pulse /min", "72"],
  ["spo2", "SpO₂ %", "98"],
  ["temperatureF", "Temp °F", "98.6"],
  ["sugarMgdl", "Sugar mg/dL", "110"],
  ["weightKg", "Weight kg", "65"],
  ["heightCm", "Height cm", "165"],
];

/** Vitals entry with large touch targets for phones at the triage desk. */
export function VitalsForm({ patientId, onSaved, compact = false }: { patientId: string; onSaved: () => void; compact?: boolean }) {
  const toast = useToast();
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const bmi = Number(v.weightKg) && Number(v.heightCm) ? (Number(v.weightKg) / (Number(v.heightCm) / 100) ** 2).toFixed(1) : null;
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const body: Record<string, number | string | null> = {};
        for (const [k] of FIELDS) body[k] = v[k] ? Number(v[k]) : null;
        body.notes = v.notes || null;
        if (FIELDS.every(([k]) => body[k] == null)) return toast("Enter at least one value", "error");
        setBusy(true);
        try {
          await post(`/patients/${patientId}/vitals`, body);
          setV({});
          toast("Vitals saved");
          onSaved();
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className={`grid gap-2.5 ${compact ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2"}`}>
        {FIELDS.map(([k, label, ph]) => (
          <label key={k} className="block">
            <span className="mb-1 block text-xs font-semibold text-muted">{label}</span>
            <input className="input num text-lg" inputMode="decimal" placeholder={ph} value={v[k] ?? ""} onChange={(e) => setV({ ...v, [k]: e.target.value.replace(/[^\d.]/g, "") })} />
          </label>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <input className="input flex-1" placeholder="Notes (optional)" value={v.notes ?? ""} onChange={(e) => setV({ ...v, notes: e.target.value })} />
        {bmi && <span className="num chip bg-paper-2 text-ink-2">BMI {bmi}</span>}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save vitals"}
        </button>
      </div>
    </form>
  );
}

/** Camera / file upload straight into the patient's record, optionally linked to a task. */
export function Uploader({ patientId, taskId, defaultCategory = "other", categories, onUploaded, label = "Add report" }: { patientId: string; taskId?: string; defaultCategory?: string; categories?: string[]; onUploaded: (n: number) => void; label?: string }) {
  const toast = useToast();
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [category, setCategory] = useState(defaultCategory);
  const [caption, setCaption] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const previews = useMemo(() => files.map((f) => (f.type.startsWith("image/") ? URL.createObjectURL(f) : null)), [files]);
  const cats = categories ?? Object.keys(CATEGORIES);

  const upload = async () => {
    let done = 0;
    setProgress(0);
    try {
      for (const raw of files) {
        const file = await prepareUpload(raw);
        const fd = new FormData();
        fd.append("file", file);
        fd.append("category", category);
        fd.append("caption", caption);
        fd.append("takenOn", istNow().date);
        if (taskId) fd.append("taskId", taskId);
        await api(`/patients/${patientId}/attachments`, { method: "POST", body: fd });
        done++;
        setProgress(done / files.length);
      }
      toast(`${done} file${done > 1 ? "s" : ""} saved to the record`);
      setFiles([]);
      setCaption("");
      onUploaded(done);
    } catch (err) {
      toast(`${done} saved. ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      setProgress(null);
    }
  };

  return (
    <div>
      <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { if (e.target.files?.length) setFiles([...files, ...e.target.files]); e.target.value = ""; }} />
      <input ref={picker} type="file" accept="image/*,application/pdf" multiple className="hidden" onChange={(e) => { if (e.target.files?.length) setFiles([...files, ...e.target.files]); e.target.value = ""; }} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-ember" onClick={() => camera.current?.click()}>
          <Camera size={18} /> {label}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => picker.current?.click()}>
          <UploadSimple size={18} /> From gallery / PDF
        </button>
      </div>
      <AnimatePresence>
        {files.length > 0 && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
            <div className="mt-3 rounded-2xl bg-paper-2 p-3">
              <div className="flex gap-2 overflow-x-auto pb-1">
                {files.map((f, i) => (
                  <div key={i} className="relative size-20 shrink-0 overflow-hidden rounded-xl bg-card">
                    {previews[i] ? <img src={previews[i]!} alt="" className="h-full w-full object-cover" /> : <FilePdf size={28} className="m-auto mt-6 text-muted" />}
                    <button type="button" className="absolute top-1 right-1 grid size-6 place-items-center rounded-full bg-ink/70 text-white" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label="Remove">
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
              {cats.length > 1 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {cats.map((k) => (
                    <button key={k} type="button" className={`btn btn-sm ${category === k ? "btn-primary" : "btn-ghost"}`} onClick={() => setCategory(k)} aria-pressed={category === k}>
                      {CATEGORIES[k]}
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-3 flex gap-2">
                <input className="input" placeholder="Note, e.g. MRI LS spine 2025" value={caption} onChange={(e) => setCaption(e.target.value)} />
                <button type="button" className="btn btn-primary shrink-0" disabled={progress !== null} onClick={upload}>
                  {progress === null ? `Save ${files.length}` : `${Math.round(progress * 100)}%`}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function Thumbs({ patientId, files, onOpen, size = "md" }: { patientId: string; files: Attachment[]; onOpen: (a: Attachment) => void; size?: "sm" | "md" | "lg" }) {
  const cls = size === "lg" ? "h-40 w-32" : size === "sm" ? "size-14" : "size-20";
  return (
    <div className="flex flex-wrap gap-2">
      {files.map((a) => (
        <button key={a.id} type="button" onClick={() => onOpen(a)} className={`group relative ${cls} overflow-hidden rounded-xl bg-paper-2 ring-1 ring-rule hover:ring-ink`} aria-label={`Open ${CATEGORIES[a.category] ?? a.category}`}>
          {isImage(a) ? <img src={fileUrl(patientId, a)} alt="" loading="lazy" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105" /> : <FilePdf size={26} className="m-auto text-muted" />}
          {size !== "sm" && <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1.5 pt-4 pb-1 text-left text-[0.65rem] font-semibold text-white">{CATEGORIES[a.category] ?? a.category}</span>}
        </button>
      ))}
    </div>
  );
}

/** Full-screen viewer with keyboard arrows. */
export function Lightbox({ patientId, files, open, onClose }: { patientId: string; files: Attachment[]; open: Attachment | null; onClose: () => void }) {
  const [idx, setIdx] = useState(0);
  const i = open ? Math.max(0, files.findIndex((f) => f.id === open.id)) : 0;
  const cur = open ? files[(i + idx + files.length) % files.length] : null;
  return (
    <AnimatePresence onExitComplete={() => setIdx(0)}>
      {cur && (
        <motion.div
          className="fixed inset-0 z-[95] flex flex-col bg-ink/95 text-paper"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowRight") setIdx(idx + 1);
            if (e.key === "ArrowLeft") setIdx(idx - 1);
          }}
          tabIndex={-1}
          ref={(el) => el?.focus()}
        >
          <div className="flex items-center justify-between gap-3 px-5 py-4">
            <p className="text-sm">
              <b>{CATEGORIES[cur.category] ?? cur.category}</b>
              <span className="text-paper/60">
                {cur.caption ? ` · ${cur.caption}` : ""} · {istDateOf(cur.created_at)} · {formatBytes(cur.size_bytes)}
              </span>
            </p>
            <div className="flex gap-2">
              {!cur.archived && <ShareButton attachmentId={cur.id} className="btn btn-sm bg-white/10 text-paper" />}
              <a href={fileUrl(patientId, cur)} target="_blank" rel="noopener" className="btn btn-sm bg-white/10 text-paper">
                Full size
              </a>
              <button type="button" onClick={onClose} className="grid size-9 place-items-center rounded-full bg-white/10" aria-label="Close">
                <X size={18} />
              </button>
            </div>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-4">
            {isImage(cur) ? (
              <motion.img key={cur.id} initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} src={fileUrl(patientId, cur)} alt={cur.caption ?? ""} className="max-h-full max-w-full rounded-xl object-contain" />
            ) : (
              <iframe title="Report" src={fileUrl(patientId, cur)} className="h-full w-full max-w-4xl rounded-xl bg-white" />
            )}
            {files.length > 1 && (
              <>
                <button type="button" onClick={() => setIdx(idx - 1)} className="absolute top-1/2 left-4 grid size-12 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-2xl" aria-label="Previous">
                  <CaretLeft size={22} />
                </button>
                <button type="button" onClick={() => setIdx(idx + 1)} className="absolute top-1/2 right-4 grid size-12 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-2xl" aria-label="Next">
                  <CaretRight size={22} />
                </button>
              </>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
