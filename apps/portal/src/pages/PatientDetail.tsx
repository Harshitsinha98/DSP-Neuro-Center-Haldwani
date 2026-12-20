import { displayMobile, formatDateLong, formatTime12, istNow } from "@dsp/shared";
import { Camera, CalendarPlus, FilePdf, Heartbeat, NotePencil, Phone, UploadSimple, WhatsappLogo } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import BookingSheet from "../components/BookingSheet";
import { Empty, Field, PageHead, Sheet, Skeleton, StatusBadge, Toggle, useAsync, useToast } from "../components/ui";
import { api, get, patch, post, type Appointment, type Service } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatBytes, prepareUpload } from "../lib/image";

type Visit = { id: string; date: string; complaints: string | null; diagnosis: string | null; prescription: string | null; advice: string | null; followup_date: string | null; appointment_id: string | null; created_at: string };
type Vitals = { id: string; recorded_at: string; bp_systolic: number | null; bp_diastolic: number | null; pulse: number | null; spo2: number | null; temperature_f: number | null; weight_kg: number | null; height_cm: number | null; sugar_mgdl: number | null; notes: string | null };
type Attachment = { id: string; visit_id: string | null; category: string; content_type: string; size_bytes: number; caption: string | null; taken_on: string | null; created_at: string };
type Profile = {
  patient: { id: string; uid: string; name: string; phone: string; age: number | null; gender: string | null; address: string | null; notes: string | null; whatsapp_opt_in: number };
  visits: Visit[];
  vitals: Vitals[];
  attachments: Attachment[];
  appointments: Appointment[];
  canEditClinical: boolean;
};

const CATEGORIES: Record<string, string> = {
  xray: "X-ray",
  ncv_emg_eeg: "NCV / EMG / EEG",
  mri_ct: "MRI / CT",
  lab: "Lab report",
  prescription: "Prescription",
  photo: "Clinical photo",
  other: "Other",
};

const istDateOf = (iso: string) => istNow(new Date(iso)).date;
const istTimeOf = (iso: string) => {
  const m = istNow(new Date(iso)).minutes;
  return formatTime12(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
};

export default function PatientDetail() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const prof = useAsync(() => get<Profile>(`/patients/${id}`), [id]);
  const settings = useAsync(() => get<{ services: Service[] }>("/settings"), []);
  const [tab, setTab] = useState<"timeline" | "files" | "bookings" | "details">("timeline");
  const [sheet, setSheet] = useState<null | "vitals" | "visit" | "upload" | "book">(null);
  const [editVisit, setEditVisit] = useState<Visit | null>(null);
  const [viewer, setViewer] = useState<Attachment | null>(null);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  const timeline = useMemo(() => {
    if (!prof.data) return [];
    const days = new Map<string, { visits: Visit[]; vitals: Vitals[]; files: Attachment[] }>();
    const at = (d: string) => days.get(d) ?? days.set(d, { visits: [], vitals: [], files: [] }).get(d)!;
    prof.data.visits.forEach((v) => at(v.date).visits.push(v));
    prof.data.vitals.forEach((v) => at(istDateOf(v.recorded_at)).vitals.push(v));
    prof.data.attachments.forEach((a) => at(istDateOf(a.created_at)).files.push(a));
    return [...days.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [prof.data]);

  if (prof.loading && !prof.data) return <Skeleton className="h-96" />;
  if (prof.error || !prof.data) return <Empty title="Patient not found">{prof.error}</Empty>;
  const { patient } = prof.data;
  const fileUrl = (a: Attachment) => `/api/patients/${patient.id}/attachments/${a.id}/file`;

  const openPicker = (useCamera: boolean) => (useCamera ? camera : picker).current?.click();
  const onFiles = (list: FileList | null) => {
    if (!list?.length) return;
    setPendingFiles([...list]);
    setSheet("upload");
  };

  return (
    <>
      <PageHead
        title={patient.name}
        sub={
          <span className="num flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="rounded-md bg-ink px-2 py-0.5 text-sm font-semibold text-paper">{patient.uid}</span>
            <span>{[patient.age ? `${patient.age} years` : null, patient.gender].filter(Boolean).join(" · ")}</span>
            <a href={`tel:+${patient.phone}`} className="inline-flex items-center gap-1 font-medium text-ink hover:underline">
              <Phone size={15} />
              {displayMobile(patient.phone)}
            </a>
            {patient.whatsapp_opt_in === 1 && (
              <span className="inline-flex items-center gap-1 text-sm text-sage">
                <WhatsappLogo size={15} /> reminders on
              </span>
            )}
          </span>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {can("records.upload") && (
          <button type="button" className="btn btn-ember h-14" onClick={() => openPicker(true)}>
            <Camera size={20} /> Photo
          </button>
        )}
        {can("records.vitals") && (
          <button type="button" className="btn btn-ghost h-14" onClick={() => setSheet("vitals")}>
            <Heartbeat size={20} /> Vitals
          </button>
        )}
        {can("records.vitals") && (
          <button type="button" className="btn btn-ghost h-14" onClick={() => { setEditVisit(null); setSheet("visit"); }}>
            <NotePencil size={20} /> {prof.data.canEditClinical ? "Visit note" : "Complaints"}
          </button>
        )}
        {can("bookings.manage") && (
          <button type="button" className="btn btn-ghost h-14" onClick={() => setSheet("book")}>
            <CalendarPlus size={20} /> Book
          </button>
        )}
      </div>
      {/* capture="environment" opens the rear camera directly on phones. */}
      <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
      <input ref={picker} type="file" accept="image/*,application/pdf" multiple className="hidden" onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />

      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-rule" role="tablist">
        {(
          [
            ["timeline", "Timeline"],
            ["files", `Files (${prof.data.attachments.length})`],
            ["bookings", `Bookings (${prof.data.appointments.length})`],
            ["details", "Details"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`relative shrink-0 px-4 py-3 text-sm font-semibold ${tab === k ? "text-ink" : "text-muted hover:text-ink"}`}>
            {label}
            {tab === k && <motion.span layoutId="tab-line" className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-ember" />}
          </button>
        ))}
      </div>

      {tab === "timeline" &&
        (timeline.length === 0 ? (
          <Empty title="No records yet">Add vitals, a visit note or upload a report to start this patient's history.</Empty>
        ) : (
          <ol className="relative space-y-6 border-l border-rule pl-6">
            {timeline.map(([day, d]) => (
              <li key={day} className="relative">
                <span className="absolute top-1.5 -left-[1.9rem] size-3 rounded-full bg-ember ring-4 ring-paper" />
                <p className="text-sm font-semibold text-muted">{formatDateLong(day, "en")}</p>
                <div className="mt-2 space-y-3">
                  {d.visits.map((v) => (
                    <article key={v.id} className="card p-4">
                      <div className="flex items-start justify-between gap-3">
                        <p className="eyebrow">Visit</p>
                        {can("records.vitals") && (
                          <button type="button" className="text-sm font-semibold text-ember hover:underline" onClick={() => { setEditVisit(v); setSheet("visit"); }}>
                            Edit
                          </button>
                        )}
                      </div>
                      <dl className="mt-2 grid gap-3 text-[0.95rem] sm:grid-cols-2">
                        {(
                          [
                            ["Complaints", v.complaints],
                            ["Diagnosis", v.diagnosis],
                            ["Prescription", v.prescription],
                            ["Advice", v.advice],
                          ] as const
                        )
                          .filter(([, val]) => val)
                          .map(([k, val]) => (
                            <div key={k}>
                              <dt className="text-xs font-semibold text-faint">{k}</dt>
                              <dd className="mt-0.5 whitespace-pre-wrap">{val}</dd>
                            </div>
                          ))}
                      </dl>
                      {v.followup_date && (
                        <p className="mt-3 inline-flex rounded-full bg-sage-soft px-3 py-1 text-sm font-semibold text-sage">Follow-up: {formatDateLong(v.followup_date, "en")}</p>
                      )}
                    </article>
                  ))}
                  {d.vitals.map((v) => (
                    <article key={v.id} className="card p-4">
                      <p className="eyebrow">Vitals · {istTimeOf(v.recorded_at)}</p>
                      <dl className="num mt-2 grid grid-cols-3 gap-3 sm:grid-cols-6">
                        {v.bp_systolic != null && <Vital k="BP" v={`${v.bp_systolic}/${v.bp_diastolic ?? "–"}`} />}
                        {v.pulse != null && <Vital k="Pulse" v={`${v.pulse}`} />}
                        {v.spo2 != null && <Vital k="SpO₂" v={`${v.spo2}%`} />}
                        {v.temperature_f != null && <Vital k="Temp" v={`${v.temperature_f}°F`} />}
                        {v.weight_kg != null && <Vital k="Weight" v={`${v.weight_kg} kg`} />}
                        {v.weight_kg != null && v.height_cm != null && <Vital k="BMI" v={(v.weight_kg / (v.height_cm / 100) ** 2).toFixed(1)} />}
                        {v.sugar_mgdl != null && <Vital k="Sugar" v={`${v.sugar_mgdl}`} />}
                      </dl>
                      {v.notes && <p className="mt-2 text-sm text-muted">{v.notes}</p>}
                    </article>
                  ))}
                  {d.files.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {d.files.map((a) => (
                        <Thumb key={a.id} a={a} url={fileUrl(a)} onOpen={() => setViewer(a)} />
                      ))}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
        ))}

      {tab === "files" && (
        <div>
          {can("records.upload") && (
            <div className="mb-4 flex gap-2">
              <button type="button" className="btn btn-ember" onClick={() => openPicker(true)}>
                <Camera size={18} /> Take photo
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => openPicker(false)}>
                <UploadSimple size={18} /> Upload files
              </button>
            </div>
          )}
          {prof.data.attachments.length === 0 ? (
            <Empty title="No files yet">Photograph reports, films and prescriptions from your phone. They are stored permanently.</Empty>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {prof.data.attachments.map((a) => (
                <button key={a.id} type="button" onClick={() => setViewer(a)} className="card group overflow-hidden text-left">
                  <div className="aspect-[4/3] bg-paper-2">
                    {a.content_type.startsWith("image/") && a.content_type !== "image/heic" ? (
                      <img src={fileUrl(a)} alt={a.caption ?? CATEGORIES[a.category]} loading="lazy" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" />
                    ) : (
                      <div className="grid h-full place-items-center text-muted">
                        <FilePdf size={40} />
                      </div>
                    )}
                  </div>
                  <div className="p-3">
                    <p className="text-sm font-semibold">{CATEGORIES[a.category] ?? a.category}</p>
                    <p className="num text-xs text-muted">
                      {formatDateLong(a.taken_on ?? istDateOf(a.created_at), "en")} · {formatBytes(a.size_bytes)}
                    </p>
                    {a.caption && <p className="mt-1 truncate text-xs text-ink-2">{a.caption}</p>}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "bookings" &&
        (prof.data.appointments.length === 0 ? (
          <Empty title="No bookings" />
        ) : (
          <ul className="card divide-y divide-rule">
            {prof.data.appointments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <span>
                  <span className="font-semibold">{a.service_name_en}</span>
                  <span className="num block text-sm text-muted">
                    {formatDateLong(a.date, "en")} · {formatTime12(a.slot_start)} · {a.token}
                  </span>
                </span>
                <StatusBadge status={a.status} />
              </li>
            ))}
          </ul>
        ))}

      {tab === "details" && <DetailsForm profile={prof.data} canEdit={can("patients.manage")} onSaved={prof.reload} />}

      {sheet === "vitals" && <VitalsSheet patientId={patient.id} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); prof.reload(); toast("Vitals saved"); }} />}
      {sheet === "visit" && (
        <VisitSheet
          patientId={patient.id}
          visit={editVisit}
          clinical={prof.data.canEditClinical}
          todaysAppointment={prof.data.appointments.find((a) => a.date === istNow().date && a.status !== "cancelled")?.id ?? null}
          onClose={() => setSheet(null)}
          onSaved={() => { setSheet(null); prof.reload(); toast("Saved"); }}
        />
      )}
      {sheet === "upload" && (
        <UploadSheet
          patientId={patient.id}
          files={pendingFiles}
          onClose={() => setSheet(null)}
          onDone={(n) => { setSheet(null); prof.reload(); setTab("files"); toast(`${n} file${n > 1 ? "s" : ""} saved`); }}
        />
      )}
      {sheet === "book" && settings.data && (
        <BookingSheet
          services={settings.data.services.filter((s) => s.active)}
          initialDate={istNow().date}
          presetPatient={{ id: patient.id, uid: patient.uid, name: patient.name, phone: patient.phone, age: patient.age, gender: patient.gender }}
          onClose={() => setSheet(null)}
          onDone={(a) => { setSheet(null); prof.reload(); toast(`Booked token ${a.token}`); }}
        />
      )}

      <Sheet open={!!viewer} onClose={() => setViewer(null)} title={viewer ? (CATEGORIES[viewer.category] ?? "File") : ""} wide>
        {viewer && (
          <div>
            {viewer.content_type.startsWith("image/") && viewer.content_type !== "image/heic" ? (
              <img src={fileUrl(viewer)} alt={viewer.caption ?? ""} className="max-h-[70dvh] w-full rounded-xl bg-ink object-contain" />
            ) : (
              <a href={fileUrl(viewer)} target="_blank" rel="noopener" className="btn btn-primary">
                Open file
              </a>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted">
                {viewer.caption ? `${viewer.caption} · ` : ""}
                {formatDateLong(istDateOf(viewer.created_at), "en")} · {formatBytes(viewer.size_bytes)}
              </p>
              <div className="flex gap-2">
                <a href={fileUrl(viewer)} target="_blank" rel="noopener" className="btn btn-ghost btn-sm">
                  Full size
                </a>
                {can("records.upload") && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={async () => {
                      if (!confirm("Hide this file from the record? It stays in the archive and can be restored by the admin.")) return;
                      await patch(`/patients/${patient.id}/attachments/${viewer.id}`, { archived: true });
                      setViewer(null);
                      prof.reload();
                    }}
                  >
                    Archive
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </Sheet>
    </>
  );
}

function Vital({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-xs text-faint">{k}</dt>
      <dd className="text-lg font-semibold">{v}</dd>
    </div>
  );
}

function Thumb({ a, url, onOpen }: { a: Attachment; url: string; onOpen: () => void }) {
  const img = a.content_type.startsWith("image/") && a.content_type !== "image/heic";
  return (
    <button type="button" onClick={onOpen} className="size-20 overflow-hidden rounded-xl bg-paper-2 ring-1 ring-rule hover:ring-ink" aria-label={`Open ${CATEGORIES[a.category]}`}>
      {img ? <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" /> : <FilePdf size={28} className="m-auto text-muted" />}
    </button>
  );
}

function VitalsSheet({ patientId, onClose, onSaved }: { patientId: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [v, setV] = useState<Record<string, string>>({});
  const fields: [string, string, string][] = [
    ["bpSystolic", "BP systolic", "120"],
    ["bpDiastolic", "BP diastolic", "80"],
    ["pulse", "Pulse /min", "72"],
    ["spo2", "SpO₂ %", "98"],
    ["temperatureF", "Temp °F", "98.6"],
    ["sugarMgdl", "Sugar mg/dL", "110"],
    ["weightKg", "Weight kg", "65"],
    ["heightCm", "Height cm", "165"],
  ];
  const bmi = Number(v.weightKg) && Number(v.heightCm) ? (Number(v.weightKg) / (Number(v.heightCm) / 100) ** 2).toFixed(1) : null;
  return (
    <Sheet open onClose={onClose} title="Record vitals">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const body: Record<string, number | string | null> = {};
          for (const [k] of fields) body[k] = v[k] ? Number(v[k]) : null;
          body.notes = v.notes || null;
          if (fields.every(([k]) => body[k] == null)) return toast("Enter at least one value", "error");
          try {
            await post(`/patients/${patientId}/vitals`, body);
            onSaved();
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), "error");
          }
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          {fields.map(([k, label, ph]) => (
            <Field key={k} label={label}>
              <input className="input num" inputMode="decimal" placeholder={ph} value={v[k] ?? ""} onChange={(e) => setV({ ...v, [k]: e.target.value.replace(/[^\d.]/g, "") })} />
            </Field>
          ))}
        </div>
        {bmi && <p className="num mt-3 text-sm text-muted">BMI {bmi}</p>}
        <Field label="Notes" className="mt-3">
          <input className="input" value={v.notes ?? ""} onChange={(e) => setV({ ...v, notes: e.target.value })} />
        </Field>
        <button type="submit" className="btn btn-primary mt-5 w-full">
          Save vitals
        </button>
      </form>
    </Sheet>
  );
}

function VisitSheet({ patientId, visit, clinical, todaysAppointment, onClose, onSaved }: { patientId: string; visit: Visit | null; clinical: boolean; todaysAppointment: string | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    complaints: visit?.complaints ?? "",
    diagnosis: visit?.diagnosis ?? "",
    prescription: visit?.prescription ?? "",
    advice: visit?.advice ?? "",
    followupDate: visit?.followup_date ?? "",
  });
  const quick = [7, 15, 30];
  return (
    <Sheet open onClose={onClose} title={visit ? "Edit visit" : "New visit note"} wide>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const body: Record<string, string | null> = { complaints: f.complaints || null };
          if (clinical) Object.assign(body, { diagnosis: f.diagnosis || null, prescription: f.prescription || null, advice: f.advice || null, followupDate: f.followupDate || null });
          try {
            if (visit) await patch(`/patients/${patientId}/visits/${visit.id}`, body);
            else await post(`/patients/${patientId}/visits`, { ...body, appointmentId: todaysAppointment });
            onSaved();
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), "error");
          }
        }}
      >
        <Field label="Complaints / history">
          <textarea className="input min-h-24" value={f.complaints} onChange={(e) => setF({ ...f, complaints: e.target.value })} />
        </Field>
        {clinical ? (
          <>
            <Field label="Diagnosis">
              <textarea className="input min-h-20" value={f.diagnosis} onChange={(e) => setF({ ...f, diagnosis: e.target.value })} />
            </Field>
            <Field label="Prescription">
              <textarea className="input min-h-28" value={f.prescription} onChange={(e) => setF({ ...f, prescription: e.target.value })} />
            </Field>
            <Field label="Advice">
              <textarea className="input min-h-16" value={f.advice} onChange={(e) => setF({ ...f, advice: e.target.value })} />
            </Field>
            <div>
              <span className="label">Follow-up</span>
              <div className="flex flex-wrap items-center gap-2">
                {quick.map((d) => {
                  const date = new Date(Date.now() + d * 86_400_000 + 330 * 60_000).toISOString().slice(0, 10);
                  return (
                    <button key={d} type="button" className={`btn btn-sm ${f.followupDate === date ? "btn-primary" : "btn-ghost"}`} onClick={() => setF({ ...f, followupDate: date })}>
                      {d} days
                    </button>
                  );
                })}
                <input type="date" className="input num !w-auto" value={f.followupDate} onChange={(e) => setF({ ...f, followupDate: e.target.value })} />
                {f.followupDate && (
                  <button type="button" className="text-sm font-semibold text-muted hover:text-ink" onClick={() => setF({ ...f, followupDate: "" })}>
                    Clear
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-xs text-faint">The patient gets a WhatsApp reminder before this date, and another if they don't come.</p>
            </div>
          </>
        ) : (
          <p className="rounded-xl bg-paper-2 px-4 py-3 text-sm text-muted">Diagnosis, prescription and follow-up are written by the doctor.</p>
        )}
        <button type="submit" className="btn btn-primary w-full">
          Save
        </button>
      </form>
    </Sheet>
  );
}

function UploadSheet({ patientId, files, onClose, onDone }: { patientId: string; files: File[]; onClose: () => void; onDone: (n: number) => void }) {
  const toast = useToast();
  const [category, setCategory] = useState("lab");
  const [caption, setCaption] = useState("");
  const [takenOn, setTakenOn] = useState(istNow().date);
  const [progress, setProgress] = useState<number | null>(null);
  const previews = useMemo(() => files.map((f) => (f.type.startsWith("image/") ? URL.createObjectURL(f) : null)), [files]);

  return (
    <Sheet open onClose={onClose} title={`Save ${files.length} file${files.length > 1 ? "s" : ""}`}>
      <div className="flex gap-2 overflow-x-auto pb-2">
        {files.map((f, i) => (
          <div key={i} className="size-24 shrink-0 overflow-hidden rounded-xl bg-paper-2">
            {previews[i] ? <img src={previews[i]!} alt="" className="h-full w-full object-cover" /> : <FilePdf size={32} className="m-auto mt-7 text-muted" />}
          </div>
        ))}
      </div>
      <div className="mt-4 space-y-4">
        <div>
          <span className="label">Type</span>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(CATEGORIES).map(([k, label]) => (
              <button key={k} type="button" className={`btn btn-sm ${category === k ? "btn-primary" : "btn-ghost"}`} onClick={() => setCategory(k)} aria-pressed={category === k}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Report date">
            <input type="date" className="input num" value={takenOn} onChange={(e) => setTakenOn(e.target.value)} />
          </Field>
          <Field label="Note (optional)">
            <input className="input" placeholder="e.g. MRI LS spine" value={caption} onChange={(e) => setCaption(e.target.value)} />
          </Field>
        </div>
        <button
          type="button"
          className="btn btn-ember w-full"
          disabled={progress !== null}
          onClick={async () => {
            let done = 0;
            setProgress(0);
            try {
              for (const raw of files) {
                const file = await prepareUpload(raw);
                const fd = new FormData();
                fd.append("file", file);
                fd.append("category", category);
                fd.append("caption", caption);
                fd.append("takenOn", takenOn);
                await api(`/patients/${patientId}/attachments`, { method: "POST", body: fd });
                done++;
                setProgress(done / files.length);
              }
              onDone(done);
            } catch (err) {
              toast(`${done} saved. ${err instanceof Error ? err.message : String(err)}`, "error");
              setProgress(null);
            }
          }}
        >
          {progress === null ? "Save to record" : `Uploading… ${Math.round(progress * 100)}%`}
        </button>
      </div>
    </Sheet>
  );
}

function DetailsForm({ profile, canEdit, onSaved }: { profile: Profile; canEdit: boolean; onSaved: () => void }) {
  const toast = useToast();
  const p = profile.patient;
  const [f, setF] = useState({ name: p.name, phone: p.phone.replace(/^91/, ""), age: p.age?.toString() ?? "", gender: p.gender ?? "", address: p.address ?? "", notes: p.notes ?? "", whatsappOptIn: p.whatsapp_opt_in === 1 });
  return (
    <form
      className="card grid gap-4 p-5 sm:grid-cols-6"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await patch(`/patients/${p.id}`, { ...f, age: f.age ? Number(f.age) : null, gender: f.gender || null, address: f.address || null, notes: f.notes || null });
          toast("Details saved");
          onSaved();
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), "error");
        }
      }}
    >
      <fieldset disabled={!canEdit} className="contents">
        <Field label="Name" className="sm:col-span-3">
          <input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Mobile" className="sm:col-span-3">
          <input className="input num" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </Field>
        <Field label="Age" className="sm:col-span-2">
          <input className="input num" value={f.age} onChange={(e) => setF({ ...f, age: e.target.value.replace(/\D/g, "") })} />
        </Field>
        <Field label="Gender" className="sm:col-span-4">
          <select className="input" value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}>
            <option value="">—</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
            <option value="other">Other</option>
          </select>
        </Field>
        <Field label="Address" className="sm:col-span-6">
          <input className="input" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
        </Field>
        <Field label="Notes (allergies, history)" className="sm:col-span-6">
          <textarea className="input min-h-20" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </Field>
        <div className="sm:col-span-6">
          <Toggle checked={f.whatsappOptIn} onChange={(v) => setF({ ...f, whatsappOptIn: v })} label="WhatsApp reminders" hint="Turn off if the patient asks to stop messages." />
        </div>
        {canEdit && (
          <button type="submit" className="btn btn-primary sm:col-span-6">
            Save details
          </button>
        )}
      </fieldset>
    </form>
  );
}
