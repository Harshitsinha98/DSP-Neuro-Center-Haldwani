import { DEPARTMENTS, istNow } from "@dsp/shared";
import { CheckCircle, Flask, Heartbeat, Pill, Play } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Link } from "react-router";
import { Lightbox, Thumbs, Uploader, VitalsForm, istDateOf, type Attachment } from "../components/records";
import { RxAttached } from "../components/RxAttached";
import { BillMaker } from "../components/PharmacyBill";
import { Empty, Skeleton, useAsync, useToast } from "../components/ui";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useOnLive } from "../lib/live";
import { since, type Task } from "../lib/workflow";

type MyTask = Task & { patient_name: string; patient_uid: string; patient_age: number | null; patient_gender: string | null; token: string; complaint: string | null; rx_id: string | null; rx_ids: string | null };

const ICON = { vitals: Heartbeat, test: Flask, pharmacy: Pill, note: CheckCircle, consult: CheckCircle } as const;

export default function Tasks() {
  const { user } = useAuth();
  const data = useAsync(() => get<{ departments: string[]; tasks: MyTask[] }>("/tasks/mine"), []);
  useOnLive(() => data.reload());
  const open = data.data?.tasks.filter((t) => ["pending", "in_progress"].includes(t.status)) ?? [];
  const done = data.data?.tasks.filter((t) => ["done", "verified"].includes(t.status)) ?? [];
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <p className="text-sm text-muted">Hello {user?.name.split(" ")[0]}</p>
        <h1 className="display text-[2.4rem]">My tasks</h1>
        {data.data && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {data.data.departments
              .filter((d) => d !== "reception")
              .map((d) => (
                <span key={d} className="chip bg-paper-2 text-ink-2">
                  {DEPARTMENTS[d as keyof typeof DEPARTMENTS]?.en ?? d}
                </span>
              ))}
          </div>
        )}
      </div>
      {!data.data ? (
        <Skeleton className="h-64" />
      ) : open.length === 0 ? (
        <Empty title="Nothing to do right now">New patients appear here with a sound as soon as reception or the doctor sends them to you.</Empty>
      ) : (
        <ul className="space-y-4">
          <AnimatePresence initial={false}>
            {open.map((t) => (
              <TaskCard key={t.id} t={t} expanded={expanded === t.id || open.length === 1} onToggle={() => setExpanded(expanded === t.id ? null : t.id)} onChanged={() => data.reload()} />
            ))}
          </AnimatePresence>
        </ul>
      )}
      {done.length > 0 && (
        <section className="mt-10">
          <p className="mb-2 text-sm font-semibold text-muted">Done today ({done.length})</p>
          <ul className="card divide-y divide-rule">
            {done.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span>
                  <b>{t.patient_name}</b> <span className="text-muted">· {DEPARTMENTS[t.department]?.en}</span>
                </span>
                <span className="text-xs text-faint">{t.amount != null ? `₹${t.amount} · ` : ""}{since(t.done_at)} ago</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function TaskCard({ t, expanded, onToggle, onChanged }: { t: MyTask; expanded: boolean; onToggle: () => void; onChanged: () => void }) {
  const toast = useToast();
  const Icon = ICON[t.kind];
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [viewer, setViewer] = useState<Attachment | null>(null);
  const [savedVitals, setSavedVitals] = useState(false);
  const [uploads, setUploads] = useState(0);
  const [billing, setBilling] = useState(false);
  const { can } = useAuth();
  const prof = useAsync(() => (expanded ? get<{ attachments: Attachment[]; vitals: { recorded_at: string }[] }>(`/patients/${t.patient_id}`) : Promise.resolve(null)), [expanded, t.patient_id, uploads, savedVitals]);
  const today = istNow().date;
  const todayFiles = prof.data?.attachments.filter((a) => istDateOf(a.created_at) === today) ?? [];
  const prescriptions = todayFiles.filter((a) => a.category === "prescription");
  const hasVitals = savedVitals || Boolean(prof.data?.vitals.some((v) => istDateOf(v.recorded_at) === today));

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok);
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.li layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 40 }} className="card overflow-hidden">
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-4 p-4 text-left sm:p-5">
        <span className={`grid size-12 shrink-0 place-items-center rounded-2xl ${t.status === "in_progress" ? "bg-sky text-white" : "bg-ember text-white"}`}>
          <Icon size={24} weight="fill" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-semibold text-muted">
            {DEPARTMENTS[t.department]?.en} · <span className="num">{t.token}</span> · {since(t.created_at)} ago
          </span>
          <span className="display block truncate text-2xl">{t.patient_name}</span>
          <span className="block truncate text-sm text-ink-2">{t.instructions || t.title}</span>
        </span>
        <span className={`chip ${t.status === "in_progress" ? "bg-sky-soft text-sky" : "bg-amber-soft text-amber"}`}>{t.status === "in_progress" ? "Working" : "New"}</span>
      </button>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="space-y-5 border-t border-rule p-4 sm:p-5">
              <p className="text-sm text-muted">
                {[t.patient_age ? `${t.patient_age} years` : null, t.patient_gender, t.patient_uid].filter(Boolean).join(" · ")}
                {t.complaint ? ` · ${t.complaint}` : ""} ·{" "}
                <Link to={`/patients/${t.patient_id}`} className="font-semibold text-ember">
                  record
                </Link>
              </p>
              {t.status === "pending" && t.kind !== "vitals" && (
                <button type="button" disabled={busy} className="btn btn-primary w-full" onClick={() => run(() => post(`/tasks/${t.id}/start`), "Started")}>
                  <Play size={18} weight="fill" /> Start {DEPARTMENTS[t.department]?.en}
                </button>
              )}

              {t.kind === "vitals" && (
                <>
                  <div>
                    <p className="label">1 · Vitals {hasVitals && <span className="text-sage">· saved</span>}</p>
                    <VitalsForm patientId={t.patient_id} compact onSaved={() => setSavedVitals(true)} />
                  </div>
                  <div>
                    <p className="label">2 · Photograph old reports, MRI/CT films, previous prescriptions</p>
                    <Uploader patientId={t.patient_id} taskId={t.id} defaultCategory="mri_ct" categories={["mri_ct", "xray", "lab", "prescription", "other"]} label="Take photo" onUploaded={(n) => setUploads((x) => x + n)} />
                  </div>
                </>
              )}

              {t.kind === "test" && (t.rx_ids ?? "").split(",").filter(Boolean).map((id) => <RxAttached key={id} rxId={id} department={t.department} />)}

              {t.kind === "test" && t.status === "in_progress" && (
                <div>
                  <p className="label">Upload the digital report (give the printout to the patient)</p>
                  <Uploader
                    patientId={t.patient_id}
                    taskId={t.id}
                    defaultCategory={t.department === "xray" ? "xray" : t.department === "neuro" ? "ncv_emg_eeg" : t.department === "pathology" ? "lab" : "other"}
                    categories={t.department === "xray" ? ["xray"] : t.department === "neuro" ? ["ncv_emg_eeg"] : t.department === "pathology" ? ["lab"] : ["photo", "other"]}
                    label="Photo / scan of report"
                    onUploaded={(n) => setUploads((x) => x + n)}
                  />
                </div>
              )}

              {t.kind === "pharmacy" && (
                <>
                  {t.rx_ids ? (
                    (t.rx_ids ?? "").split(",").map((id) => <RxAttached key={id} rxId={id} department="pharmacy" />)
                  ) : (
                    <div>
                      <p className="label">Prescription</p>
                      {prescriptions.length ? <Thumbs patientId={t.patient_id} files={prescriptions} onOpen={setViewer} size="lg" /> : <p className="text-sm text-faint">No photo of today's prescription. Ask the patient for the paper prescription.</p>}
                    </div>
                  )}
                  {can("pharmacy.manage") && (
                    <button type="button" className="btn btn-ember h-14 w-full text-base" onClick={() => setBilling(true)}>
                      <Pill size={20} weight="fill" /> Make GST bill from prescription
                    </button>
                  )}
                  {billing && <BillMaker appointmentId={t.appointment_id} onClose={() => setBilling(false)} onDone={() => (setBilling(false), onChanged())} />}
                  {t.status === "in_progress" && !can("pharmacy.manage") && (
                    <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
                      <label className="block">
                        <span className="label">Bill amount (₹)</span>
                        <input className="input num text-xl" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
                      </label>
                      <div>
                        <span className="label">Receipt copy</span>
                        <Uploader patientId={t.patient_id} taskId={t.id} defaultCategory="receipt" categories={["receipt"]} label="Photo of receipt" onUploaded={(n) => setUploads((x) => x + n)} />
                      </div>
                    </div>
                  )}
                </>
              )}

              {(t.status === "in_progress" || t.kind === "vitals") && !(t.kind === "pharmacy" && can("pharmacy.manage")) && (
                <>
                  {t.kind === "test" && (
                    <label className="block">
                      <span className="label">Charges for this test (₹)</span>
                      <input className="input num text-xl" inputMode="numeric" placeholder="e.g. 450" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
                      <span className="mt-1 block text-xs text-faint">Added to the patient's file and the checkout total.</span>
                    </label>
                  )}
                  {t.kind !== "pharmacy" && <input className="input" placeholder="Note for reception / doctor (optional)" value={note} onChange={(e) => setNote(e.target.value)} />}
                  <button
                    type="button"
                    disabled={busy || (t.kind === "vitals" && !hasVitals) || (t.kind === "pharmacy" && !amount)}
                    className="btn btn-ember h-14 w-full text-base"
                    onClick={() => run(() => post(`/tasks/${t.id}/done`, { note: note || undefined, amount: t.kind === "pharmacy" || (t.kind === "test" && amount) ? Number(amount) : undefined }), t.kind === "vitals" ? "Sent to reception for verification" : "Done. Reception has been updated.")}
                  >
                    <CheckCircle size={20} weight="fill" /> {t.kind === "vitals" ? (hasVitals ? "Done, send to reception" : "Save vitals first") : t.kind === "pharmacy" ? "Medicines given" : "Test done"}
                  </button>
                  {uploads > 0 && <p className="text-center text-xs text-sage">{uploads} file{uploads > 1 ? "s" : ""} added to the record</p>}
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {prof.data && <Lightbox patientId={t.patient_id} files={todayFiles} open={viewer} onClose={() => setViewer(null)} />}
    </motion.li>
  );
}
