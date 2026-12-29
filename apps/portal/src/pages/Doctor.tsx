import { BUZZ_PRESETS, DEPARTMENTS, ORDERABLE, STAGE_LABELS, formatDateLong, formatTime12, istNow, type Department } from "@dsp/shared";
import { ArrowUp, ArrowDown, BellRinging, CaretDown, Check, Clock, FileText, Flask, Heartbeat, Note, Pill, Prescription, SealCheck, Stethoscope, User } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Lightbox, Thumbs, Uploader, istDateOf, type Attachment, type Vitals } from "../components/records";
import { RxEditor, useRxEditor } from "../components/RxEditor";
import Timeline from "../components/Timeline";
import { Empty, Skeleton, Toggle, useAsync, useToast } from "../components/ui";
import { get, post, type Appointment } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useOnLive } from "../lib/live";
import { TASK_TONE, orderedOn, since, type Task, type Visit } from "../lib/workflow";

type NewResult = { id: string; appointment_id: string; patient_id: string; patient_name: string; token: string; date: string; department: Department; tests: string; status: string; updated_at: string };

type Profile = {
  patient: { id: string; uid: string; name: string; phone: string; age: number | null; gender: string | null; notes: string | null };
  visits: { id: string; appointment_id: string | null; date: string; complaints: string | null; diagnosis: string | null; prescription: string | null; advice: string | null; followup_date: string | null }[];
  vitals: Vitals[];
  attachments: Attachment[];
  appointments: Appointment[];
  tasks: (Task & { done_name: string | null })[];
};

function Spark({ values, label, unit }: { values: number[]; label: string; unit: string }) {
  if (values.length < 2) return null;
  const v = [...values].reverse();
  const min = Math.min(...v);
  const max = Math.max(...v);
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * 100},${max === min ? 50 : 90 - ((x - min) / (max - min)) * 80}`).join(" ");
  return (
    <div className="rounded-2xl bg-paper-2 px-3 py-2.5">
      <p className="text-xs text-muted">
        {label} trend · last {v.length}
      </p>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="mt-1 h-10 w-full" aria-hidden="true">
        <polyline points={pts} fill="none" stroke="var(--color-ember)" strokeWidth="3" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <p className="num text-xs text-ink-2">
        {min}–{max} {unit}
      </p>
    </div>
  );
}

function CallAssistant({ attendingId }: { attendingId?: string }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<{ id: string; created_at: string; acked_at: string | null; acked_name: string | null } | null>(null);
  const load = () => get<{ last: typeof status }>("/buzz/status").then((r) => setStatus(r.last)).catch(() => {});
  useOnLive(load);
  const ringing = Boolean(status && !status.acked_at && Date.now() - new Date(status.created_at).getTime() < 30 * 60_000);
  useEffect(() => {
    if (!ringing) return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [ringing]);

  const buzz = async (preset?: string) => {
    setOpen(false);
    try {
      await post("/buzz", { preset, appointmentId: attendingId });
      toast("Reception is being called");
      load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <div className="relative">
      <div className="flex overflow-hidden rounded-2xl shadow-[0_20px_40px_-20px_rgba(214,67,28,0.8)]">
        <motion.button type="button" whileTap={{ scale: 0.97 }} onClick={() => buzz("come")} className="relative flex items-center gap-3 bg-ember px-5 py-3.5 text-left text-white">
          <span className="relative grid size-10 place-items-center rounded-full bg-white/15">
            {ringing && <span className="ping absolute inset-0 rounded-full text-white/40" />}
            <BellRinging size={22} weight="fill" />
          </span>
          <span>
            <span className="block text-base font-semibold">{ringing ? "Calling reception…" : "Call assistant"}</span>
            <span className="block text-xs text-white/75">
              {ringing ? `Ringing for ${since(status!.created_at)}` : status?.acked_at ? `${status.acked_name ?? "Reception"} answered ${since(status.acked_at)} ago` : "Buzzer rings at reception"}
            </span>
          </span>
        </motion.button>
        <button type="button" onClick={() => setOpen(!open)} className="border-l border-white/20 bg-ember px-3 text-white hover:bg-ember-deep" aria-label="More messages" aria-expanded={open}>
          <CaretDown size={18} />
        </button>
      </div>
      <AnimatePresence>
        {open && (
          <motion.ul initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} className="card absolute right-0 z-20 mt-2 w-72 overflow-hidden p-1.5">
            {BUZZ_PRESETS.map((p) => (
              <li key={p.key}>
                <button type="button" onClick={() => buzz(p.key)} className="w-full rounded-xl px-3 py-2.5 text-left hover:bg-paper-2">
                  <span className="block font-semibold">{p.en}</span>
                  <span className="block text-sm text-muted">{p.hi}</span>
                </button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function Doctor() {
  const toast = useToast();
  const today = istNow().date;
  const { user, can } = useAuth();
  const [allDoctors, setAllDoctors] = useState(false);
  const board = useAsync(() => get<{ visits: Visit[] }>(`/board?date=${today}${allDoctors ? "" : "&mine=1"}`), [today, allDoctors]);
  useOnLive(() => board.reload());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const all = board.data?.visits ?? [];
  const consultOf = (v: Visit) => v.tasks.find((t) => t.kind === "consult" && t.assigned_to === user?.id && ["pending", "in_progress"].includes(t.status));
  // Patients another doctor referred to me, and my own patients (or everyone's, when "All doctors" is on).
  const referred = all.filter((v) => consultOf(v));
  // General OPD (not tied to one doctor) belongs to every doctor with full rights.
  const pool = Boolean(user?.isDoctor) && can("frontdesk.manage");
  const isMine = (v: Visit) => v.assigned_doctor_id === user?.id || (!v.assigned_doctor_id && pool);
  const visits = all.filter((v) => allDoctors || (isMine(v) && !(consultOf(v) && v.assigned_doctor_id !== user?.id && !pool)));
  const withMe = referred.find((v) => consultOf(v)?.status === "in_progress");
  // "Now attending" only once this doctor has the patient: a general-OPD patient in the cabin
  // is taken first (claimed), so two doctors sharing the OPD don't both attend them.
  const attending = visits.find((v) => v.stage === "with_doctor" && v.assigned_doctor_id === user?.id) ?? withMe;
  const unclaimed = pool ? visits.filter((v) => v.stage === "with_doctor" && !v.assigned_doctor_id) : [];
  const nav = useNavigate();
  const results = useAsync(() => (user?.isDoctor ? get<{ results: NewResult[] }>("/doctor/results") : Promise.resolve({ results: [] as NewResult[] })), [user?.id]);
  useOnLive(() => results.reload());
  const openResult = async (r: NewResult) => {
    post(`/tasks/${r.id}/seen`).then(() => results.reload()).catch(() => {});
    if (all.some((v) => v.id === r.appointment_id)) setPreviewId(r.appointment_id === attending?.id ? null : r.appointment_id);
    else nav(`/patients/${r.patient_id}`);
  };
  const take = async (v: Visit) => {
    try {
      await post(`/visits/${v.id}/claim`);
      setPreviewId(null);
      board.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
      board.reload();
    }
  };
  // Nobody in the cabin: open the first patient referred to me so the file can be read before calling them in.
  const current = (previewId && all.find((v) => v.id === previewId)) || attending || unclaimed[0] || referred[0] || null;
  const unsigned = all.filter((v) => (v.rx_drafts ?? 0) > 0 && isMine(v));
  const queue = {
    ready: visits.filter((v) => v.stage === "ready" || v.stage === "review"),
    preparing: visits.filter((v) => ["arrived", "vitals", "vitals_done"].includes(v.stage ?? "") || (!v.stage && v.status === "arrived")),
    tests: visits.filter((v) => ["tests", "pharmacy"].includes(v.stage ?? "")),
    expected: visits.filter((v) => !v.stage && ["booked", "confirmed"].includes(v.status)),
    done: visits.filter((v) => v.stage === "done" || v.status === "completed" || v.stage === "checkout"),
  };
  useEffect(() => {
    if (attending && previewId === attending.id) setPreviewId(null);
  }, [attending?.id]);
  // Opening the patient's file counts as seeing their new results.
  useEffect(() => {
    const seen = (results.data?.results ?? []).filter((r) => r.appointment_id === current?.id);
    if (!seen.length) return;
    Promise.all(seen.map((r) => post(`/tasks/${r.id}/seen`))).then(() => results.reload()).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, results.data]);

  const QueueItem = ({ v, hint }: { v: Visit; hint?: string }) => (
    <li>
      <button
        type="button"
        onClick={() => setPreviewId(v.id === attending?.id ? null : v.id)}
        className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition ${current?.id === v.id ? "bg-ink text-paper" : "hover:bg-paper-2"}`}
      >
        <span className={`num grid h-9 w-12 shrink-0 place-items-center rounded-lg text-[0.75rem] font-bold ${current?.id === v.id ? "bg-white/10" : "bg-paper-2"}`}>{v.token}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{v.patient_name}</span>
          <span className={`block truncate text-xs ${current?.id === v.id ? "text-paper/60" : "text-muted"}`}>{hint ?? (v.stage ? STAGE_LABELS[v.stage].en : formatTime12(v.slot_start))}</span>
        </span>
      </button>
    </li>
  );

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-muted">{formatDateLong(today, "en")}</p>
          <h1 className="display text-[2.4rem]">Doctor console</h1>
          {(user?.role === "admin" || can("frontdesk.manage")) && (
            <div className="mt-2 inline-flex rounded-full bg-paper-2 p-1 text-sm font-semibold">
              {([false, true] as const).map((v) => (
                <button key={String(v)} type="button" onClick={() => setAllDoctors(v)} className={`rounded-full px-3 py-1 ${allDoctors === v ? "bg-card shadow-sm" : "text-muted"}`}>
                  {v ? "All doctors" : "My patients"}
                </button>
              ))}
            </div>
          )}
        </div>
        <CallAssistant attendingId={attending?.id} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[19rem_1fr]">
        <aside className="space-y-5 xl:sticky xl:top-6 xl:self-start">
          <div className="card-dark p-5">
            <p className="text-xs font-semibold tracking-wider text-paper/50 uppercase">Queue</p>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              {[
                ["Ready", queue.ready.length],
                ["Preparing", queue.preparing.length],
                ["Tests", queue.tests.length],
              ].map(([k, n]) => (
                <div key={k} className="rounded-2xl bg-white/5 py-2.5">
                  <p className="num display text-3xl">{n}</p>
                  <p className="text-xs text-paper/55">{k}</p>
                </div>
              ))}
            </div>
          </div>
          {unsigned.length > 0 && (
            <div className="rounded-2xl bg-amber-soft p-3 text-sm text-amber">
              <b>{unsigned.length} unsigned prescription{unsigned.length > 1 ? "s" : ""}</b> · {unsigned.map((v) => v.patient_name).join(", ")}. WhatsApp waits until you sign.
            </div>
          )}
          {(results.data?.results.length ?? 0) > 0 && (
            <section className="card p-3">
              <p className="mb-1.5 flex items-center gap-1.5 px-1 text-xs font-semibold text-ember">
                <Flask size={14} weight="fill" /> New results ({results.data!.results.length})
              </p>
              <ul className="space-y-0.5">
                {results.data!.results.slice(0, 8).map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => openResult(r)} className="w-full rounded-xl px-2 py-2 text-left hover:bg-paper-2">
                      <span className="block truncate text-sm font-semibold">{r.patient_name}</span>
                      <span className="block truncate text-xs text-muted">
                        {r.tests}
                        {r.status === "awaiting_report" ? " · sample taken, report later" : ""} · {since(r.updated_at)} ago
                        {r.date !== today ? ` · ${formatDateLong(r.date, "en")}` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {unclaimed.length > 0 && (
            <section>
              <p className="mb-1.5 px-3 text-xs font-semibold text-ember">In the cabin · not taken yet</p>
              <ul className="space-y-0.5">
                {unclaimed.map((v) => (
                  <QueueItem key={v.id} v={v} hint="General OPD · tap Take patient" />
                ))}
              </ul>
            </section>
          )}
          {referred.length > 0 && (
            <section>
              <p className="mb-1.5 px-3 text-xs font-semibold text-ember">Referred to you</p>
              <ul className="space-y-0.5">
                {referred.map((v) => {
                  const k = consultOf(v)!;
                  return <QueueItem key={v.id} v={v} hint={`${k.status === "in_progress" ? "With you" : "Waiting"} · from ${v.doctor_name ?? "doctor"}${k.instructions ? ` · ${k.instructions}` : ""}`} />;
                })}
              </ul>
            </section>
          )}
          {[
            ["Waiting for you", queue.ready, (v: Visit) => (v.stage === "review" ? "Back with reports" : `Ready ${since(v.stage_at)}`)],
            ["Being prepared", queue.preparing, (v: Visit) => (v.stage ? STAGE_LABELS[v.stage].en : "Arrived")],
            ["In tests / pharmacy", queue.tests, (v: Visit) => v.tasks.filter((t) => t.kind !== "note" && t.kind !== "vitals").map((t) => `${t.kind === "consult" ? t.title : DEPARTMENTS[t.department].en}${t.status === "done" ? " (done)" : ""}`).join(", ")],
            ["Expected", queue.expected, (v: Visit) => formatTime12(v.slot_start)],
          ].map(([title, list, hint]) =>
            (list as Visit[]).length ? (
              <section key={title as string}>
                <p className="mb-1.5 px-3 text-xs font-semibold text-faint">{title as string}</p>
                <ul className="space-y-0.5">
                  {(list as Visit[]).map((v) => (
                    <QueueItem key={v.id} v={v} hint={(hint as (v: Visit) => string)(v)} />
                  ))}
                </ul>
              </section>
            ) : null,
          )}
          <p className="px-3 text-xs text-faint">{queue.done.length} seen today</p>
        </aside>

        <section className="min-w-0">
          {!board.data ? (
            <Skeleton className="h-[32rem]" />
          ) : current ? (
            <Attending
              // Remount once the patient is taken, so the pad opens instead of the preview.
              key={`${current.id}:${current.assigned_doctor_id ?? ""}`}
              visit={current}
              consult={consultOf(current) ?? null}
              preview={current.id !== attending?.id && consultOf(current)?.status !== "in_progress"}
              onTake={pool && current.stage === "with_doctor" && !current.assigned_doctor_id ? () => take(current) : undefined}
              onChanged={() => {
                setPreviewId(null);
                board.reload();
              }}
              toast={toast}
            />
          ) : (
            <div className="card flex flex-col items-center px-6 py-20 text-center">
              <span className="grid size-16 place-items-center rounded-full bg-paper-2 text-muted">
                <Stethoscope size={30} />
              </span>
              <p className="display mt-5 text-3xl">Cabin is free</p>
              <p className="mt-2 max-w-sm text-muted">{queue.ready.length ? `${queue.ready.length} patient${queue.ready.length > 1 ? "s are" : " is"} ready. Ask reception to send the next one.` : "Nobody is ready yet. Patients appear here once reception verifies their vitals."}</p>
              {queue.ready.length > 0 && (
                <button type="button" className="btn btn-primary mt-6" onClick={() => post("/buzz", { preset: "next" }).then(() => toast("Asked reception for the next patient"))}>
                  Send the next patient
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function Attending({ visit, consult, preview, onTake, onChanged, toast }: { visit: Visit; consult: Task | null; preview: boolean; onTake?: () => void; onChanged: () => void; toast: ReturnType<typeof useToast> }) {
  const { user } = useAuth();
  const doctors = useAsync(() => get<{ doctors: { id: string; name: string; speciality: string; feeMode: string; fee: number | null }[] }>("/doctors"), []);
  const [refer, setRefer] = useState<Record<string, string>>({});
  const [waive, setWaive] = useState(false);
  // A referred doctor can refer onward, but not back to the visit's own doctor (that's "send back").
  const otherDoctors = (doctors.data?.doctors ?? []).filter((d) => d.id !== user?.id && !(consult && d.id === visit.doctor_id));
  const [medsNow, setMedsNow] = useState(false);
  const myFee = (doctors.data?.doctors ?? []).find((d) => d.id === user?.id);
  const prof = useAsync(() => get<Profile>(`/patients/${visit.patient_id}`), [visit.patient_id, visit.updated_at]);
  const [viewer, setViewer] = useState<Attachment | null>(null);
  const [orders, setOrders] = useState<Partial<Record<Department, string>>>({});
  const [note, setNote] = useState("");
  const [returnToMe, setReturnToMe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"rx" | "record">(preview ? "record" : "rx");
  const today = istNow().date;
  const ed = useRxEditor(visit.id);
  const rx = ed.data;

  // Tests written on the pad for an in-house department go to that department;
  // medicines go to the pharmacy. The doctor can still untick any of them.
  const rxOrderKey = rx ? JSON.stringify([rx.investigations.map((t) => [t.department, t.name, t.side]), rx.medicines.length > 0, rx.pharmacy]) : "";
  // The tests for each department, sent as items so the technician enters an amount per test.
  // Tests already ordered on this visit (e.g. before the reports came back) are not ordered again.
  // Keyed on the tasks themselves, not the array (a new one comes with every live refresh).
  const alreadyKey = visit.tasks.filter((t) => t.status !== "cancelled" && (t.kind === "test" || t.kind === "pharmacy")).map((t) => t.id).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const already = useMemo(() => orderedOn(visit.tasks), [alreadyKey]);
  const itemsFor = (d: Department) =>
    (rx?.investigations ?? []).filter((t) => t.department === d && !already.has(d, t)).map((t) => ({ name: t.name, ...(t.testId ? { testId: t.testId } : {}), ...(t.side ? { side: t.side } : {}) }));
  const autoText = (d: Department) => itemsFor(d).map((t) => (t.side ? `${t.name} (${t.side})` : t.name)).join(", ");
  useEffect(() => {
    if (!rx) return;
    setOrders((o) => {
      const next = { ...o };
      const byDept = new Map<Department, string[]>();
      for (const t of rx.investigations) {
        const d = t.department as Department | null;
        if (d && !already.has(d, t)) byDept.set(d, [...(byDept.get(d) ?? []), t.side ? `${t.name} (${t.side})` : t.name]);
      }
      for (const [d, names] of byDept) next[d] = names.join(", ");
      if (rx.medicines.length && rx.pharmacy && !already.pharmacy && !("pharmacy" in next)) next.pharmacy = "As per prescription";
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rxOrderKey, alreadyKey]);

  const p = prof.data;
  const past = useMemo(() => (p ? p.appointments.filter((a) => a.id !== visit.id && a.status === "completed") : []), [p, visit.id]);
  const todayVitals = p?.vitals.filter((v) => istDateOf(v.recorded_at) === today)[0];
  const prevVitals = p?.vitals.find((v) => istDateOf(v.recorded_at) !== today);
  const files = p?.attachments ?? [];
  const todayFiles = files.filter((a) => istDateOf(a.created_at) === today);
  const olderFiles = files.filter((a) => istDateOf(a.created_at) !== today);
  const pastVisits = p?.visits.filter((v) => v.appointment_id !== visit.id) ?? [];
  const thisVisitTasks = visit.tasks.filter((t) => t.kind !== "vitals");
  const results = (p?.tasks ?? []).filter((t) => t.appointment_id === visit.id && t.status === "done" && t.kind === "test");

  const delta = (a?: number | null, b?: number | null) => (a != null && b != null && a !== b ? (a > b ? <ArrowUp size={12} className="text-ember" /> : <ArrowDown size={12} className="text-sage" />) : null);

  async function finish() {
    setBusy(true);
    try {
      if (ed.needsSign) await ed.sign();
      // Unsaved or failed save: it must reach the server before the visit moves on.
      else if (ed.save !== "saved" && ed.save !== "idle") await ed.flush();
      const orderList = (Object.entries(orders) as [Department, string][]).map(([department, instructions]) => {
        const items = department === "pharmacy" ? [] : itemsFor(department);
        // Typed text goes as a note; if it is just the list of tests, the items say it already.
        return { department, instructions: instructions && instructions !== autoText(department) ? instructions : items.length ? undefined : instructions || undefined, ...(items.length ? { items } : {}) };
      });
      const r = consult
        ? await post<{ next: string; fee: number | null }>(`/consults/${consult.id}/finish`, {
            orders: orderList,
            noteForReception: note || undefined,
            returnToReferrer: returnToMe,
            waiveFee: waive,
            pharmacyNow: medsNow,
            consults: Object.entries(refer).map(([doctorId, n]) => ({ doctorId, note: n || undefined })),
          })
        : await post<{ next: string; fee?: number | null }>(`/visits/${visit.id}/finish`, {
            orders: orderList,
            noteForReception: note || undefined,
            diagnosis: rx?.diagnosis || undefined,
            // Only when the pad is loaded: null clears the follow-up, so don't send it blind.
            ...(rx ? { followupDate: rx.followupDate ?? null } : {}),
            returnToDoctor: returnToMe,
            pharmacyNow: medsNow,
            consults: Object.entries(refer).map(([doctorId, n]) => ({ doctorId, note: n || undefined })),
          });
      toast(r.next === "tests" ? "Sent on" : r.next === "pharmacy" ? "Sent to the pharmacy" : "Consultation finished");
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  }

  if (!p) return <Skeleton className="h-[32rem]" />;

  return (
    <div className="space-y-5">
      {/* Patient header */}
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="card-dark relative overflow-hidden p-6 sm:p-7">
        <div className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full bg-ember/25 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="flex flex-wrap items-center gap-2 text-sm text-paper/60">
              {consult ? (
                <span className="chip bg-sky text-white">Referred by {visit.doctor_name ?? "doctor"}{consult.status === "pending" ? " · waiting" : ""}</span>
              ) : preview ? (
                <span className="chip bg-white/10 text-paper">Preview · {visit.stage ? STAGE_LABELS[visit.stage].en : "not arrived"}</span>
              ) : (
                <span className="chip bg-ember text-white">Now attending</span>
              )}
              <span className="num">{visit.token}</span>·<span className="num">{p.patient.uid}</span>
            </p>
            <h2 className="display mt-3 text-[2.6rem] leading-none">{p.patient.name}</h2>
            <p className="mt-2 text-paper/70">
              {[p.patient.age ? `${p.patient.age} years` : null, p.patient.gender, visit.service_name_en].filter(Boolean).join(" · ")}
            </p>
          </div>
          <div className="text-right">
            {past.length === 0 ? (
              <span className="chip bg-sky text-white">New patient</span>
            ) : (
              <span className="chip bg-sage text-white">Returning · {past.length} visit{past.length > 1 ? "s" : ""}</span>
            )}
            {past[0] && <p className="mt-2 text-xs text-paper/55">Last seen {formatDateLong(past[0].date, "en")}</p>}
            {visit.stage === "review" && <p className="chip mt-2 bg-amber text-white">Back with test results</p>}
          </div>
        </div>
        {consult?.instructions && (
          <p className="relative mt-4 rounded-2xl bg-sky/25 p-3.5 text-sm">
            <b>Note from {visit.doctor_name}:</b> {consult.instructions}
          </p>
        )}
        {(visit.complaint || p.patient.notes) && (
          <div className="relative mt-5 grid gap-3 sm:grid-cols-2">
            {visit.complaint && (
              <div className="rounded-2xl bg-white/5 p-3.5">
                <p className="text-xs font-semibold tracking-wider text-paper/45 uppercase">Today's complaint</p>
                <p className="mt-1">{visit.complaint}</p>
              </div>
            )}
            {p.patient.notes && (
              <div className="rounded-2xl bg-ember/15 p-3.5">
                <p className="text-xs font-semibold tracking-wider text-paper/45 uppercase">Allergies / history</p>
                <p className="mt-1">{p.patient.notes}</p>
              </div>
            )}
          </div>
        )}
      </motion.div>

      <div className="no-print flex gap-1 rounded-2xl bg-paper-2 p-1" role="tablist">
        {(
          [
            ["rx", "Prescription", Prescription],
            ["record", "Vitals, reports & history", FileText],
          ] as const
        ).map(([k, label, Icon]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${tab === k ? "bg-card shadow-sm" : "text-muted hover:text-ink"}`}>
            <Icon size={17} weight={tab === k ? "fill" : "regular"} className={tab === k ? "text-ember" : ""} />
            {label}
            {k === "rx" && ed.status === "final" && !ed.needsSign && <SealCheck size={15} weight="fill" className="text-sage" />}
          </button>
        ))}
      </div>

      <div className={`grid gap-5 ${tab === "rx" ? "2xl:grid-cols-[1fr_20rem]" : "2xl:grid-cols-[1fr_24rem]"}`}>
        <div className="min-w-0 space-y-5">
          {tab === "rx" ? (
            <RxEditor ed={ed} toast={toast} onSigned={() => prof.reload()} />
          ) : (
          <>
          {/* Vitals */}
          <section className="card p-5">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-semibold">
                <Heartbeat size={18} className="text-ember" /> Vitals today
              </h3>
              {prevVitals && <span className="text-xs text-faint">Arrows compare with {istDateOf(prevVitals.recorded_at)}</span>}
            </div>
            {todayVitals ? (
              <dl className="num mt-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
                {(
                  [
                    ["BP", todayVitals.bp_systolic != null ? `${todayVitals.bp_systolic}/${todayVitals.bp_diastolic ?? "–"}` : null, delta(todayVitals.bp_systolic, prevVitals?.bp_systolic)],
                    ["Pulse", todayVitals.pulse, delta(todayVitals.pulse, prevVitals?.pulse)],
                    ["SpO₂", todayVitals.spo2 != null ? `${todayVitals.spo2}%` : null, null],
                    ["Temp", todayVitals.temperature_f != null ? `${todayVitals.temperature_f}°F` : null, null],
                    ["Weight", todayVitals.weight_kg != null ? `${todayVitals.weight_kg}kg` : null, delta(todayVitals.weight_kg, prevVitals?.weight_kg)],
                    ["Sugar", todayVitals.sugar_mgdl, delta(todayVitals.sugar_mgdl, prevVitals?.sugar_mgdl)],
                  ] as const
                ).map(([k, val, d]) => (
                  <div key={k} className="rounded-2xl bg-paper-2 px-3 py-2.5">
                    <dt className="flex items-center justify-between text-xs text-muted">
                      {k} {d}
                    </dt>
                    <dd className="text-xl font-semibold">{val ?? "—"}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="mt-3 text-sm text-faint">No vitals recorded today.</p>
            )}
            {p.vitals.length > 1 && (
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <Spark label="Systolic BP" unit="mmHg" values={p.vitals.map((v) => v.bp_systolic).filter((x): x is number => x != null).slice(0, 10)} />
                <Spark label="Weight" unit="kg" values={p.vitals.map((v) => v.weight_kg).filter((x): x is number => x != null).slice(0, 10)} />
                <Spark label="Sugar" unit="mg/dL" values={p.vitals.map((v) => v.sugar_mgdl).filter((x): x is number => x != null).slice(0, 10)} />
              </div>
            )}
          </section>

          {/* Reports */}
          <section className="card p-5">
            <h3 className="flex items-center gap-2 font-semibold">
              <FileText size={18} className="text-ember" /> Reports & scans
            </h3>
            {results.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {results.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-sage-soft px-3 py-2 text-sm">
                    <Check size={14} className="text-sage" /> <b>{DEPARTMENTS[t.department].en}</b> done by {t.done_name ?? "staff"}
                    {t.result_note && <span className="text-ink-2">· {t.result_note}</span>}
                  </li>
                ))}
              </ul>
            )}
            {todayFiles.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 text-xs font-semibold text-muted">Today</p>
                <Thumbs patientId={p.patient.id} files={todayFiles} onOpen={setViewer} size="lg" />
              </div>
            )}
            {olderFiles.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 text-xs font-semibold text-muted">Earlier ({olderFiles.length})</p>
                <Thumbs patientId={p.patient.id} files={olderFiles.slice(0, 24)} onOpen={setViewer} />
              </div>
            )}
            {files.length === 0 && <p className="mt-3 text-sm text-faint">No reports in the record.</p>}
            {!preview && (
              <div className="mt-4 border-t border-rule pt-4">
                <Uploader patientId={p.patient.id} defaultCategory="prescription" categories={["prescription", "photo", "other"]} label="Photo of prescription" onUploaded={() => prof.reload()} />
              </div>
            )}
          </section>

          {/* Timeline */}
          <section className="card p-5">
            <h3 className="mb-4 flex items-center gap-2 font-semibold">
              <Clock size={18} className="text-ember" /> Timeline · every visit, test and report by day
            </h3>
            <Timeline profile={p as any} onOpenFile={setViewer} limitDays={12} />
            <Link to={`/patients/${p.patient.id}`} className="mt-4 inline-flex text-sm font-semibold text-ember hover:underline">
              Open full record
            </Link>
          </section>
          </>
          )}
        </div>

        {/* Orders */}
        <aside className="2xl:sticky 2xl:top-6 2xl:self-start">
          {consult?.status === "pending" ? (
            <div className="card p-5">
              <h3 className="display text-2xl">Referred to you</h3>
              <p className="mt-1 text-sm text-muted">Read the file and the referring doctor's prescription. Call the patient in when ready; reception is buzzed to send them.</p>
              <button
                type="button"
                className="btn btn-ember mt-4 h-12 w-full"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await post(`/consults/${consult.id}/start`);
                    toast("Reception is sending the patient");
                    onChanged();
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e), "error");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Call patient in
              </button>
            </div>
          ) : preview && onTake ? (
            <div className="card p-5">
              <h3 className="display text-2xl">Take this patient?</h3>
              <p className="mt-1 text-sm text-muted">Reception sent this general OPD patient in. Take them so the other doctor's screen doesn't show them too.</p>
              <button type="button" className="btn btn-ember mt-4 h-12 w-full" onClick={onTake}>
                Take patient
              </button>
            </div>
          ) : preview ? (
            <div className="card p-5 text-sm text-muted">
              <User size={20} className="mb-2" />
              This patient is not in your cabin yet. Orders open once reception sends them in.
              {thisVisitTasks.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1">
                  {thisVisitTasks.map((t) => (
                    <span key={t.id} className={`chip ${TASK_TONE[t.status]}`}>
                      {DEPARTMENTS[t.department].en}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="card p-5">
              <h3 className="display text-2xl">Send patient to</h3>
              <p className="mt-1 text-sm text-muted">Tests and medicines on the prescription are picked here. The prescription goes with the patient to every department.</p>
              <div className="mt-4 grid grid-cols-2 gap-2">
                {ORDERABLE.map((d) => {
                  const on = d in orders;
                  const Icon = d === "pharmacy" ? Pill : Flask;
                  return (
                    <motion.button
                      key={d}
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      aria-pressed={on}
                      onClick={() => {
                        const next = { ...orders };
                        if (on) delete next[d];
                        else next[d] = "";
                        setOrders(next);
                      }}
                      className={`flex items-center gap-2 rounded-2xl px-3 py-3 text-left text-sm font-semibold ring-1 transition ${on ? "bg-ink text-paper ring-ink" : "bg-card ring-rule hover:ring-ink"}`}
                    >
                      <Icon size={18} weight={on ? "fill" : "regular"} className={on ? "text-ember" : "text-muted"} />
                      {DEPARTMENTS[d].en}
                    </motion.button>
                  );
                })}
              </div>
              <AnimatePresence initial={false}>
                {(Object.keys(orders) as Department[]).map((d) => (
                  <motion.label key={d} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="mt-3 block overflow-hidden">
                    <span className="label">{DEPARTMENTS[d].en} · what to do</span>
                    <input className="input" placeholder={d === "xray" ? "e.g. LS spine AP/Lat" : d === "pathology" ? "e.g. CBC, Vit B12, HbA1c" : d === "mri" ? "e.g. MRI LS Spine" : d === "pharmacy" ? "As per prescription" : ""} value={orders[d] ?? ""} onChange={(e) => setOrders({ ...orders, [d]: e.target.value })} />
                  </motion.label>
                ))}
              </AnimatePresence>
              {otherDoctors.length > 0 && (
                <div className="mt-4">
                  <span className="label">{consult ? "Refer on to another doctor" : "Refer to another doctor"}</span>
                  <div className="grid gap-2">
                    {otherDoctors.map((d) => {
                      const on = d.id in refer;
                      return (
                        <div key={d.id}>
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={() => {
                              const next = { ...refer };
                              if (on) delete next[d.id];
                              else next[d.id] = "";
                              setRefer(next);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-2xl px-3 py-2.5 text-left text-sm ring-1 transition ${on ? "bg-ink text-paper ring-ink" : "bg-card ring-rule hover:ring-ink"}`}
                          >
                            <span>
                              <span className="block font-semibold">{d.name}</span>
                              <span className={`block text-xs ${on ? "text-paper/60" : "text-muted"}`}>
                                {d.speciality || "Doctor"} · {d.feeMode === "extra" && d.fee ? `₹${d.fee} added to bill` : "no extra fee"}
                              </span>
                            </span>
                            <Stethoscope size={18} className={on ? "text-ember" : "text-muted"} />
                          </button>
                          {on && <input className="input mt-1.5" placeholder={`Note for ${d.name}, e.g. IFT + core exercises`} value={refer[d.id]} onChange={(e) => setRefer({ ...refer, [d.id]: e.target.value })} />}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {(Object.keys(orders).some((d) => d !== "pharmacy") || Object.keys(refer).length > 0 || consult) && (
                <div className="mt-3 rounded-2xl bg-paper-2 px-3">
                  <Toggle checked={returnToMe} onChange={setReturnToMe} label={consult ? `Send back to ${visit.doctor_name ?? "the referring doctor"} afterwards` : "Send back to me afterwards"} />
                </div>
              )}
              {"pharmacy" in orders && (Object.keys(orders).some((d) => d !== "pharmacy") || Object.keys(refer).length > 0 || visit.tasks.some((t) => (t.kind === "test" || t.kind === "consult") && ["waiting", "pending", "in_progress"].includes(t.status))) && (
                <div className="mt-2 rounded-2xl bg-paper-2 px-3">
                  <Toggle checked={medsNow} onChange={setMedsNow} label="Give medicines now" hint="Don't wait for the tests to finish" />
                </div>
              )}
              {consult && myFee?.feeMode === "extra" && myFee.fee ? (
                <div className="mt-2 rounded-2xl bg-paper-2 px-3">
                  <Toggle checked={!waive} onChange={(v) => setWaive(!v)} label={`Charge my fee ₹${myFee.fee}`} hint="Added to the patient's bill at checkout" />
                </div>
              ) : null}

              <label className="mt-4 block">
                <span className="label flex items-center gap-1.5">
                  <Note size={14} /> Note for reception
                </span>
                <textarea className="input min-h-20" placeholder="e.g. Book follow-up after 2 weeks, give physio for 10 days" value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <div className={`mt-4 flex items-center gap-2 rounded-2xl px-3 py-2.5 text-sm ${ed.isEmpty ? "bg-paper-2 text-muted" : ed.needsSign ? "bg-amber-soft text-amber" : "bg-sage-soft text-sage"}`}>
                <Prescription size={18} weight="fill" />
                {ed.isEmpty ? "No prescription written" : ed.needsSign ? `Prescription will be signed${ed.sendWhatsApp ? ", sent on WhatsApp" : ""}${ed.printAtReception ? " and printed" : ""}` : `Prescription ${ed.number} signed`}
              </div>
              {rx?.followupDate && <p className="mt-2 text-xs text-faint">Follow-up {formatDateLong(rx.followupDate, "en")}. WhatsApp reminder goes a day before.</p>}

              <button type="button" disabled={busy} onClick={finish} className="btn btn-ember mt-5 h-14 w-full text-base">
                {busy ? "Saving…" : Object.keys(orders).length + Object.keys(refer).length ? `Finish & send to ${Object.keys(orders).length + Object.keys(refer).length} place${Object.keys(orders).length + Object.keys(refer).length > 1 ? "s" : ""}` : "Finish consultation"}
              </button>
            </div>
          )}
        </aside>
      </div>
      <Lightbox patientId={p.patient.id} files={files} open={viewer} onClose={() => setViewer(null)} />
    </div>
  );
}
