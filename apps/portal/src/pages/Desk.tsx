import { DEPARTMENTS, ORDERABLE, STAGE_LABELS, addDays, formatDateLong, formatTime12, istNow, type Department, type Stage } from "@dsp/shared";
import { ArrowRight, Bell, CheckCircle, ClipboardText, ClockCounterClockwise, Flask, Heartbeat, Lightning, Note, Phone, Plus, Stethoscope, Trash, Warning } from "@phosphor-icons/react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import BillSheet from "../components/BillSheet";
import BookingSheet from "../components/BookingSheet";
import SendTestsSheet from "../components/SendTestsSheet";
import { Lightbox, Thumbs, VitalsForm, istDateOf, type Attachment, type Vitals } from "../components/records";
import { Hi, Sheet, Skeleton, useAsync, useToast } from "../components/ui";
import { get, post, type Service } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useOnLive, useWakeLock } from "../lib/live";
import { FINISHED, OPEN, TASK_TONE, itemLabel, since, taskItems, type Task, type TeamMember, type Visit } from "../lib/workflow";
import { TaskFixSheet } from "./Tasks";
import { SideChips, TestSearch, testLabel, type LabTest, type Side } from "../components/TestPicker";

type Col = { key: string; title: string; icon: typeof Bell; tone: string; match: (v: Visit) => boolean };

const stageOf = (v: Visit): Stage | "expected" | null => {
  if (v.stage) return v.stage;
  if (v.status === "arrived") return "arrived";
  if (v.status === "in_consultation") return "with_doctor";
  if (v.status === "completed") return "done";
  if (["booked", "confirmed"].includes(v.status)) return "expected";
  return null;
};

// Six lanes so the whole clinic fits on one screen; the card shows the exact step.
const COLS: Col[] = [
  { key: "expected", title: "Expected", icon: ClipboardText, tone: "bg-paper-2", match: (v) => stageOf(v) === "expected" },
  { key: "arrived", title: "Arrived & vitals", icon: Heartbeat, tone: "bg-amber-soft", match: (v) => ["arrived", "vitals", "vitals_done"].includes(stageOf(v) as string) },
  { key: "ready", title: "Ready for doctor", icon: ArrowRight, tone: "bg-sage-soft", match: (v) => stageOf(v) === "ready" || stageOf(v) === "review" },
  { key: "with_doctor", title: "With doctor", icon: Stethoscope, tone: "bg-ink text-paper", match: (v) => stageOf(v) === "with_doctor" },
  { key: "tests", title: "Tests & pharmacy", icon: Flask, tone: "bg-sky-soft", match: (v) => stageOf(v) === "tests" || stageOf(v) === "pharmacy" },
  { key: "checkout", title: "Checkout", icon: CheckCircle, tone: "bg-sage-soft", match: (v) => stageOf(v) === "checkout" },
];

export default function Desk() {
  // The counter screen stays on while it is open (no dimming mid-shift).
  useWakeLock();
  const toast = useToast();
  const today = istNow().date;
  const [date, setDate] = useState(today);
  const board = useAsync(() => get<{ visits: Visit[] }>(`/board?date=${date}`), [date]);
  const team = useAsync(() => get<{ team: TeamMember[] }>("/team"), []);
  const services = useAsync(() => get<{ services: Service[] }>("/settings"), []);
  const [mobileCol, setMobileCol] = useState("arrived");
  const [allocate, setAllocate] = useState<Visit | null>(null);
  const [verify, setVerify] = useState<Visit | null>(null);
  const [route, setRoute] = useState<Visit | null>(null);
  const [billing, setBilling] = useState<Visit | null>(null);
  const [booking, setBooking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [chip, setChip] = useState<{ t: Task; v: Visit } | null>(null);
  const [closing, setClosing] = useState<Visit | null>(null);
  const [forTests, setForTests] = useState<Visit | null>(null);
  // Visits from earlier days that were started but never billed or closed.
  const stale = useAsync(() => (date === today ? get<{ visits: Visit[] }>("/board/stale") : Promise.resolve({ visits: [] as Visit[] })), [date]);
  const [, tick] = useState(0);
  useOnLive(() => (board.reload(), stale.reload()));
  useEffect(() => {
    const id = setInterval(() => tick((x) => x + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const visits = board.data?.visits ?? [];
  const notes = visits.flatMap((v) => v.tasks.filter((t) => t.kind === "note" && t.status === "pending").map((t) => ({ t, v })));
  // Each doctor has their own cabin.
  const cabinBusy = (v: Visit) => visits.some((x) => x.id !== v.id && stageOf(x) === "with_doctor" && (x.doctor_id ?? "") === (v.doctor_id ?? ""));
  const doneCount = visits.filter((v) => stageOf(v) === "done").length;

  async function act(v: Visit, path: string, body?: unknown, okMsg?: string) {
    setBusyId(v.id);
    try {
      await post(`/visits/${v.id}/${path}`, body ?? {});
      if (okMsg) toast(okMsg);
      board.reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusyId(null);
    }
  }

  // A plain render function (not a component defined inside Desk) so cards are not
  // remounted on every live refresh, which swallowed clicks and replayed animations.
  const renderCard = (v: Visit) => {
    const s = stageOf(v);
    const vit = v.tasks.find((t) => t.kind === "vitals" && t.status !== "cancelled");
    const work = v.tasks.filter((t) => t.kind === "test" || t.kind === "pharmacy" || t.kind === "consult");
    const charged = v.tasks.filter((t) => t.amount != null && t.status !== "cancelled");
    const bill = charged.length ? charged.reduce((sum, t) => sum + (t.amount ?? 0), 0) : null;
    const busy = busyId === v.id;
    return (
      <motion.li key={v.id} layout layoutId={v.id} initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }} transition={{ type: "spring", stiffness: 420, damping: 34 }} className="card p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1">
            <span className={`num rounded-lg px-2 py-1 text-xs font-bold ${s === "with_doctor" ? "bg-ember text-white" : "bg-ink text-paper"}`}>{v.token}</span>
            {s !== "expected" && s !== "done" && (
              <button
                type="button"
                disabled={busy}
                aria-pressed={Boolean(v.priority)}
                title={v.priority ? "Priority patient (tap to remove)" : "Mark as priority / emergency"}
                onClick={() => act(v, "priority", { on: !v.priority }, v.priority ? "Priority removed" : `${v.patient_name} is a priority patient`)}
                className={`flex items-center gap-0.5 rounded-lg px-1.5 py-1 text-xs font-bold ${v.priority ? "bg-ember text-white" : "text-faint hover:bg-paper-2 hover:text-ember"}`}
              >
                <Lightning size={12} weight="fill" />
                {v.priority ? "Priority" : ""}
              </button>
            )}
          </span>
          <a href={`tel:+${v.patient_phone}`} className="grid size-7 shrink-0 place-items-center rounded-lg text-muted hover:bg-paper-2 hover:text-ink" aria-label={`Call ${v.patient_name}`}>
            <Phone size={15} />
          </a>
        </div>
        <Link to={`/patients/${v.patient_id}`} className="mt-1.5 block leading-snug font-semibold [overflow-wrap:anywhere] hover:underline">
          {v.patient_name}
        </Link>
        <p className="text-xs text-muted">
          {[v.patient_age ? `${v.patient_age}y` : null, v.patient_gender?.[0]?.toUpperCase(), formatTime12(v.slot_start), v.service_code].filter(Boolean).join(" · ")}
        </p>
        {(s === "vitals" || s === "vitals_done" || s === "pharmacy") && (
          <p className={`chip mt-2 ${s === "vitals" ? "bg-sky-soft text-sky" : s === "vitals_done" ? "bg-violet-soft text-violet" : "bg-amber-soft text-amber"}`}>
            {s === "vitals" ? "Vitals in progress" : s === "vitals_done" ? "Vitals done · verify" : "At pharmacy"}
          </p>
        )}
        <RxStatus v={v} onChanged={() => board.reload()} />
        {(v.complaint || v.is_followup === 1 || s === "review" || (v.paid_online ?? 0) > 0 || v.rx_id) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(v.paid_online ?? 0) > 0 && <span className="chip num bg-sage text-white">Paid online ₹{v.paid_online}</span>}
            {v.rx_id && (
              <a href={`/rx/${v.rx_id}?print=1`} target="_blank" rel="noreferrer" className="chip bg-[#2b3f6c] text-white hover:opacity-90" title="Print prescription">
                ℞ Print
              </a>
            )}
            {s === "review" && <span className="chip bg-ember-soft text-ember-deep">Show reports to doctor</span>}
            {v.is_followup === 1 && <span className="chip bg-sage-soft text-sage">Follow-up</span>}
            {v.complaint && <span className="truncate text-xs text-ink-2">{v.complaint}</span>}
          </div>
        )}
        {s === "vitals" && vit && (
          <p className="mt-2 text-xs text-muted">
            <b className="text-ink-2">{vit.assigned_name ?? "Staff"}</b> · {vit.status === "in_progress" ? "working" : "assigned"} {since(vit.created_at)} ago
          </p>
        )}
        {work.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {work.map((t) => {
              // Open tests can be removed or moved; finished ones reopened (wrong "done").
              const fixable = (t.kind === "test" && OPEN.includes(t.status)) || ((t.kind === "test" || t.kind === "pharmacy") && FINISHED.includes(t.status));
              const text = `${t.kind === "consult" ? t.title : DEPARTMENTS[t.department].en}${t.status === "awaiting_report" ? " · report later" : ""}${t.amount != null ? ` ₹${t.amount}` : ""}`;
              return fixable ? (
                <button key={t.id} type="button" className={`chip ${TASK_TONE[t.status]} hover:ring-1 hover:ring-ink`} title={t.cancel_reason ?? "Change this"} onClick={() => setChip({ t, v })}>
                  {text}
                </button>
              ) : (
                <span key={t.id} className={`chip ${TASK_TONE[t.status]}`} title={t.cancel_reason ?? undefined}>
                  {text}
                </span>
              );
            })}
          </div>
        )}
        {s && s !== "expected" && s !== "done" && v.stage_at && <p className="mt-2 text-xs text-faint">In this step for {since(v.stage_at)}</p>}

        <div className="mt-3 flex flex-wrap gap-1.5">
          {s === "expected" && date === today && (
            <button type="button" disabled={busy} className="btn btn-primary btn-sm flex-1" onClick={() => act(v, "arrive", {}, `${v.patient_name} arrived`)}>
              Mark arrived<Hi>आ गए</Hi>
            </button>
          )}
          {s === "arrived" && (
            <>
              <button type="button" className="btn btn-primary btn-sm flex-1" onClick={() => setAllocate(v)}>
                Allocate vitals<Hi>वाइटल्स</Hi>
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setVerify(v)}>
                Do it myself
              </button>
              {/* Only tests, no doctor: skip vitals and the doctor. */}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForTests(v)}>
                <Flask size={14} /> Send for tests
              </button>
            </>
          )}
          {v.priority === 1 && ["arrived", "vitals", "vitals_done"].includes(s ?? "") && (
            <button type="button" disabled={busy} className="btn btn-ember btn-sm w-full" onClick={() => act(v, "send-to-doctor", {}, `${v.patient_name} sent straight in`)}>
              <Lightning size={14} weight="fill" /> Send in now (priority)<Hi>तुरंत भेजें</Hi>
            </button>
          )}
          {s === "vitals" && (
            <button type="button" className="btn btn-ghost btn-sm flex-1" onClick={() => setAllocate(v)}>
              Reassign
            </button>
          )}
          {s === "vitals_done" && (
            <button type="button" className="btn btn-sm flex-1 bg-violet text-white" onClick={() => setVerify(v)}>
              Review & verify<Hi>जाँचें</Hi>
            </button>
          )}
          {(s === "ready" || s === "review") && (
            <button type="button" disabled={busy} className={`btn btn-sm flex-1 ${cabinBusy(v) ? "btn-ghost" : "btn-ember"}`} onClick={() => act(v, "send-to-doctor", {}, `${v.patient_name} sent to ${v.doctor_name ?? "the doctor"}`)}>
              Send to {shortDoctor(v.doctor_name)}{cabinBusy(v) ? " (cabin busy)" : ""}<Hi>डॉक्टर के पास</Hi>
            </button>
          )}
          {s === "with_doctor" && (
            <button
              type="button"
              disabled={busy}
              className="btn btn-ghost btn-sm flex-1"
              title="The doctor has seen the patient but did not press Finish"
              onClick={() => act(v, "doctor-done", {}, `${v.patient_name} moved on`)}
            >
              Doctor done, move on <ArrowRight size={14} />
            </button>
          )}
          {(s === "tests" || s === "pharmacy" || s === "checkout") && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRoute(v)}>
              <Plus size={14} /> Department
            </button>
          )}
          {s === "checkout" && charged.length > 0 && (
            <div className="w-full rounded-xl bg-paper-2 px-3 py-2 text-xs">
              {charged.map((t) => (
                <p key={t.id} className="num flex justify-between">
                  <span>{t.kind === "consult" ? `Consultation · ${t.title}` : DEPARTMENTS[t.department].en}</span>
                  <span>₹{t.amount}</span>
                </p>
              ))}
              <p className="num mt-1 flex justify-between border-t border-rule pt-1 font-semibold">
                <span>Department charges</span>
                <span>₹{bill}</span>
              </p>
            </div>
          )}
          {s === "checkout" && (
            <button type="button" disabled={busy} className="btn btn-ember btn-sm flex-1" onClick={() => setBilling(v)}>
              Bill & complete<Hi>बिल</Hi>
            </button>
          )}
          {s === "checkout" && (
            <button type="button" className="w-full text-center text-xs font-semibold text-faint hover:text-ink" onClick={() => setClosing(v)}>
              Complete without bill
            </button>
          )}
        </div>
      </motion.li>
    );
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-2 sm:gap-3">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <div>
            <p className="text-sm text-muted">{formatDateLong(date, "en")}</p>
            <h1 className="display text-[2rem] leading-none sm:text-[2.4rem]">Front desk</h1>
          </div>
          <dl className="flex gap-1.5">
            {[
              ["In clinic", visits.filter((v) => !["expected", "done", null].includes(stageOf(v) as string)).length],
              ["Expected", visits.filter((v) => stageOf(v) === "expected").length],
              ["Done", doneCount],
            ].map(([k, n]) => (
              <div key={k} className="rounded-xl bg-card px-3 py-1.5 ring-1 ring-rule">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="num text-lg leading-tight font-semibold">{n}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl bg-card p-1 ring-1 ring-rule">
            {[addDays(today, -1), today, addDays(today, 1)].map((d) => (
              <button key={d} type="button" onClick={() => setDate(d)} className={`rounded-lg px-2.5 py-1.5 text-sm font-semibold sm:px-3 ${date === d ? "bg-ink text-paper" : "text-muted hover:text-ink"}`}>
                {d === today ? "Today" : d < today ? "Yesterday" : "Tomorrow"}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-ember" onClick={() => setBooking(true)}>
            <Plus size={18} weight="bold" /> <span className="sm:hidden">Walk-in</span><span className="hidden sm:inline">Walk-in / booking</span><Hi>नया मरीज़</Hi>
          </button>
        </div>
      </div>

      {(stale.data?.visits.length ?? 0) > 0 && (
        <section className="mb-4 rounded-3xl bg-amber-soft p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber">
            <ClockCounterClockwise size={18} /> Open from earlier days ({stale.data!.visits.length}) · bill or close them
          </p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {stale.data!.visits.map((v) => (
              <li key={v.id} className="flex items-center gap-2 rounded-2xl bg-card px-3 py-2 text-sm ring-1 ring-rule">
                <span>
                  <b>{v.patient_name}</b> <span className="num text-muted">· {v.token}</span>
                  <span className="block text-xs text-muted">
                    {formatDateLong(v.date, "en")} · {v.stage ? STAGE_LABELS[v.stage].en : v.status}
                  </span>
                </span>
                <Link to={`/patients/${v.patient_id}`} className="btn btn-ghost btn-sm">
                  Open
                </Link>
                <button type="button" className="btn btn-ember btn-sm" onClick={() => setBilling(v)}>
                  Bill<Hi>बिल</Hi>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <AnimatePresence>
        {notes.length > 0 && (
          <motion.section initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mb-6 rounded-3xl bg-ink p-5 text-paper">
            <p className="flex items-center gap-2 text-sm font-semibold text-paper/70">
              <Note size={18} /> Notes from the doctor
            </p>
            <ul className="mt-3 space-y-2">
              {notes.map(({ t, v }) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/5 px-4 py-3">
                  <span>
                    <b>{v.patient_name}</b> <span className="text-paper/50">· {v.token}</span>
                    <span className="mt-0.5 block text-paper/85">{t.instructions}</span>
                  </span>
                  <span className="flex gap-2">
                    <button type="button" className="btn btn-sm bg-white/10 text-paper" onClick={() => setRoute(v)}>
                      Send to department
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm bg-paper text-ink"
                      onClick={async () => {
                        await post(`/tasks/${t.id}/ack`);
                        board.reload();
                      }}
                    >
                      Done
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </motion.section>
        )}
      </AnimatePresence>

      {/* Mobile: one column at a time */}
      <div className="scroll-x -mx-4 mb-4 flex gap-1.5 overflow-x-auto px-4 lg:hidden">
        {COLS.map((c) => {
          const n = visits.filter(c.match).length;
          return (
            <button key={c.key} type="button" onClick={() => setMobileCol(c.key)} className={`btn btn-sm shrink-0 ${mobileCol === c.key ? "btn-primary" : "btn-ghost"}`}>
              {c.title}
              <span className={`num grid h-5 min-w-5 place-items-center rounded-full px-1 text-xs ${n ? "bg-ember text-white" : "bg-paper-2 text-faint"}`}>{n}</span>
            </button>
          );
        })}
      </div>

      {!board.data ? (
        <div className="grid gap-3 lg:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-80" />
          ))}
        </div>
      ) : (
        <LayoutGroup>
          <div
            className="desk-grid grid gap-3 lg:grid-cols-3"
            style={{ ["--desk-cols" as string]: COLS.map((c) => (visits.some(c.match) ? "minmax(0,1fr)" : "minmax(7.5rem,0.55fr)")).join(" ") }}
          >
            {COLS.map((c) => {
              const items = visits.filter(c.match);
              const Icon = c.icon;
              return (
                <section key={c.key} className={`min-w-0 flex-col ${mobileCol === c.key ? "flex" : "hidden lg:flex"}`}>
                  <header className="mb-2 flex items-center justify-between gap-2 px-1">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
                      <span className={`grid size-7 place-items-center rounded-lg ${c.tone}`}>
                        <Icon size={15} weight="bold" />
                      </span>
                      <span className="truncate">{c.title}</span>
                    </span>
                    <span className={`num grid h-6 min-w-6 place-items-center rounded-full px-1.5 text-xs font-semibold ${items.length ? "bg-ink text-paper" : "text-faint"}`}>{items.length}</span>
                  </header>
                  {/* Each lane scrolls on its own so the board stays one screen tall. */}
                  <ul className="desk-lane min-h-24 space-y-2 overflow-y-auto rounded-3xl bg-paper-2/60 p-1.5">
                    <AnimatePresence initial={false}>
                      {items.map((v) => renderCard(v))}
                    </AnimatePresence>
                    {items.length === 0 && <li className="px-3 py-6 text-center text-xs text-faint">Nobody here</li>}
                  </ul>
                </section>
              );
            })}
          </div>
        </LayoutGroup>
      )}

      {allocate && team.data && (
        <AllocateSheet
          visit={allocate}
          team={team.data.team}
          load={(id) => visits.reduce((n, v) => n + v.tasks.filter((t) => t.assigned_to === id && OPEN.includes(t.status)).length, 0)}
          onClose={() => setAllocate(null)}
          onDone={(name) => {
            setAllocate(null);
            board.reload();
            toast(`Sent to ${name}`);
          }}
        />
      )}
      {verify && (
        <VerifySheet
          visit={verify}
          onClose={() => setVerify(null)}
          onDone={() => {
            setVerify(null);
            board.reload();
          }}
        />
      )}
      {billing && (
        <BillSheet
          visit={billing}
          onClose={() => setBilling(null)}
          onDone={() => {
            setBilling(null);
            board.reload();
            stale.reload();
          }}
        />
      )}
      {chip && (chip.t.kind === "test" && OPEN.includes(chip.t.status) ? (
        <TaskChipSheet
          task={chip.t}
          visit={chip.v}
          onClose={() => setChip(null)}
          onDone={() => {
            setChip(null);
            board.reload();
          }}
        />
      ) : (
        <ReopenSheet
          task={chip.t}
          visit={chip.v}
          onClose={() => setChip(null)}
          onDone={() => {
            setChip(null);
            board.reload();
          }}
        />
      ))}
      {closing && (
        <CompleteSheet
          visit={closing}
          onClose={() => setClosing(null)}
          onDone={() => {
            setClosing(null);
            board.reload();
            stale.reload();
          }}
        />
      )}
      {forTests && (
        <SendTestsSheet
          patient={{ id: forTests.patient_id, name: forTests.patient_name, uid: forTests.patient_uid, phone: forTests.patient_phone }}
          onClose={() => setForTests(null)}
          onDone={(r) => {
            setForTests(null);
            board.reload();
            toast(`${forTests.patient_name} sent for tests${r.token ? ` · ${r.token}` : ""}`);
          }}
        />
      )}
      {route && (
        <RouteSheet
          visit={route}
          onClose={() => setRoute(null)}
          onDone={() => {
            setRoute(null);
            board.reload();
          }}
        />
      )}
      {booking && services.data && (
        <BookingSheet
          services={services.data.services.filter((s) => s.active)}
          initialDate={today}
          defaultSource="walk_in"
          onClose={() => setBooking(false)}
          onDone={(a) => {
            setBooking(false);
            board.reload();
            toast(`Token ${a.token} for ${a.patient_name}`);
          }}
        />
      )}
    </div>
  );
}

function AllocateSheet({ visit, team, load, onClose, onDone }: { visit: Visit; team: TeamMember[]; load: (id: string) => number; onClose: () => void; onDone: (name: string) => void }) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const people = useMemo(() => team.filter((m) => m.departments.includes("triage")).sort((a, b) => load(a.id) - load(b.id)), [team]);
  return (
    <Sheet open onClose={onClose} title={`Vitals for ${visit.patient_name}`}>
      <p className="text-sm text-muted">The person you pick gets this patient on their phone to record vitals and photograph old reports.</p>
      <ul className="mt-4 space-y-2">
        {people.length === 0 && <li className="rounded-xl bg-amber-soft px-4 py-3 text-sm">No staff with “Vitals & reports” yet. Add it to someone in Staff → Manage.</li>}
        {people.map((m) => {
          const n = load(m.id);
          return (
            <li key={m.id}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded-2xl bg-card px-4 py-3 text-left ring-1 ring-rule transition hover:ring-ink"
                onClick={async () => {
                  try {
                    await post(`/visits/${visit.id}/allocate`, { userId: m.id, instructions: note || undefined });
                    onDone(m.name);
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e), "error");
                  }
                }}
              >
                <span>
                  <span className="block font-semibold">{m.name}</span>
                  <span className="text-xs text-muted">{m.staffType ?? m.role}</span>
                </span>
                <span className={`chip ${n === 0 ? "bg-sage-soft text-sage" : "bg-amber-soft text-amber"}`}>{n === 0 ? "Free" : `${n} patient${n > 1 ? "s" : ""}`}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <input className="input mt-4" placeholder="Instruction (optional), e.g. check sugar too" value={note} onChange={(e) => setNote(e.target.value)} />
    </Sheet>
  );
}

type Profile = { patient: { id: string; uid: string }; vitals: Vitals[]; attachments: Attachment[] };

function VerifySheet({ visit, onClose, onDone }: { visit: Visit; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const prof = useAsync(() => get<Profile>(`/patients/${visit.patient_id}`), [visit.patient_id]);
  const [open, setOpen] = useState<Attachment | null>(null);
  const today = istNow().date;
  const todayVitals = prof.data?.vitals.filter((v) => istDateOf(v.recorded_at) === today) ?? [];
  const todayFiles = prof.data?.attachments.filter((a) => istDateOf(a.created_at) === today) ?? [];
  const v = todayVitals[0];
  const vitTask = visit.tasks.find((t) => t.kind === "vitals" && t.status !== "cancelled");
  return (
    <Sheet open onClose={onClose} title={`Verify · ${visit.patient_name}`} wide>
      {!prof.data ? (
        <Skeleton className="h-48" />
      ) : (
        <div className="space-y-5">
          {vitTask?.done_name && (
            <p className="text-sm text-muted">
              Recorded by <b className="text-ink">{vitTask.done_name}</b> {since(vitTask.done_at)} ago{vitTask.result_note ? ` · “${vitTask.result_note}”` : ""}
            </p>
          )}
          {v ? (
            <dl className="num grid grid-cols-3 gap-2 sm:grid-cols-6">
              {(
                [
                  ["BP", v.bp_systolic != null ? `${v.bp_systolic}/${v.bp_diastolic ?? "–"}` : null],
                  ["Pulse", v.pulse],
                  ["SpO₂", v.spo2 != null ? `${v.spo2}%` : null],
                  ["Temp", v.temperature_f != null ? `${v.temperature_f}°F` : null],
                  ["Weight", v.weight_kg != null ? `${v.weight_kg} kg` : null],
                  ["Sugar", v.sugar_mgdl],
                ] as const
              ).map(([k, val]) => (
                <div key={k} className="rounded-2xl bg-paper-2 px-3 py-2.5">
                  <dt className="text-xs text-muted">{k}</dt>
                  <dd className="text-lg font-semibold">{val ?? "—"}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <div className="rounded-2xl bg-amber-soft p-4">
              <p className="flex items-center gap-2 font-semibold text-amber">
                <Warning size={18} /> No vitals yet today
              </p>
              <div className="mt-3">
                <VitalsForm patientId={visit.patient_id} onSaved={prof.reload} compact />
              </div>
            </div>
          )}
          <div>
            <p className="label">Reports added today ({todayFiles.length})</p>
            {todayFiles.length ? <Thumbs patientId={visit.patient_id} files={todayFiles} onOpen={setOpen} /> : <p className="text-sm text-faint">None. That's fine if the patient brought nothing.</p>}
          </div>
          <div className="flex justify-end gap-2 border-t border-rule pt-4">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Later
            </button>
            <button
              type="button"
              className="btn btn-ember"
              disabled={!v && !visit.priority}
              onClick={async () => {
                try {
                  await post(`/visits/${visit.id}/verify`);
                  toast("Verified. Send to doctor is unlocked.");
                  onDone();
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), "error");
                }
              }}
            >
              <CheckCircle size={18} /> Verified, ready for doctor
            </button>
          </div>
          <Lightbox patientId={visit.patient_id} files={todayFiles} open={open} onClose={() => setOpen(null)} />
        </div>
      )}
    </Sheet>
  );
}

/**
 * Prescription on WhatsApp, as reception sees it: unsigned, waiting for the
 * visit to end, sent, or not sent (with a one-tap manual fallback).
 */
/** "Dr. Deepak Singh Panwar" → "Dr Deepak", so buttons stay on one line. */
function shortDoctor(name?: string | null) {
  if (!name) return "doctor";
  const parts = name.replace(/^Dr\.?\s*/i, "").split(/\s+/);
  return `Dr ${parts[0] ?? ""}`;
}

function RxStatus({ v, onChanged }: { v: Visit; onChanged: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!v.rx_id && !(v.rx_drafts ?? 0)) return null;
  const sendNow = async () => {
    setBusy(true);
    try {
      const r = await post<{ result: string }>(`/visits/${v.id}/prescriptions/send`);
      toast(r.result === "sending" ? "Prescription sent on WhatsApp" : `Not sent: ${r.result}`, r.result === "sending" ? "ok" : "info");
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const byHand = async () => {
    try {
      const r = await get<{ waUrl: string }>(`/visits/${v.id}/prescriptions/share`);
      window.open(r.waUrl, "_blank", "noopener");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  const failed = v.rx_wa_status === "failed" || v.rx_wa_status === "skipped";
  let tone = "bg-paper-2 text-muted";
  let text = "";
  if ((v.rx_drafts ?? 0) > 0) [tone, text] = ["bg-amber-soft text-amber", "℞ not signed yet"];
  else if (failed) [tone, text] = ["bg-ember-soft text-ember-deep", `℞ WhatsApp not sent${v.rx_wa_error ? `: ${v.rx_wa_error}` : ""}`];
  else if ((v.rx_unsent ?? 0) > 0) [tone, text] = ["bg-sky-soft text-sky", v.rx_wa_status === "sent" ? "℞ updated, WhatsApp after visit" : "℞ WhatsApp after visit"];
  else if (v.rx_wa_status === "sent" || v.rx_wa_status === "delivered" || v.rx_wa_status === "read") [tone, text] = ["bg-sage-soft text-sage", `℞ on WhatsApp ✓${v.rx_wa_status === "read" ? " read" : ""}`];
  else if (v.rx_wa_status === "pending" || v.rx_wa_status === "sending") [tone, text] = ["bg-sky-soft text-sky", "℞ sending…"];
  else [tone, text] = ["bg-paper-2 text-muted", "℞ not on WhatsApp"];
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className={`chip max-w-full truncate ${tone}`} title={text}>
        {text}
      </span>
      {v.rx_id && !(v.rx_drafts ?? 0) && (failed || (v.rx_unsent ?? 0) > 0 || !v.rx_wa_status) && (
        <button type="button" disabled={busy} onClick={sendNow} className="text-xs font-semibold text-ink-2 hover:text-ember hover:underline">
          Send now
        </button>
      )}
      {v.rx_id && failed && (
        <button type="button" onClick={byHand} className="text-xs font-semibold text-ink-2 hover:text-ember hover:underline">
          Send by hand
        </button>
      )}
    </div>
  );
}

const ROUTE_CATS: Partial<Record<Department, LabTest["category"][]>> = { xray: ["xray"], ct: ["ct"], mri: ["mri"], usg: ["usg"], neuro: ["neuro"], pathology: ["blood"] };

export function RouteSheet({ visit, onClose, onDone }: { visit: Visit; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [dep, setDep] = useState<Department>("xray");
  const [doctorId, setDoctorId] = useState<string | null>(null);
  const doctors = useAsync(() => get<{ doctors: { id: string; name: string; speciality: string }[] }>("/doctors"), []);
  const others = (doctors.data?.doctors ?? []).filter((d) => d.id !== visit.doctor_id);
  const [note, setNote] = useState(visit.tasks.find((t) => t.kind === "note" && t.status === "pending")?.instructions ?? "");
  // Tests from the list for lab and imaging, so the technician gets one amount box per test.
  const [picked, setPicked] = useState<{ testId?: string; name: string; side?: Side; sided?: boolean; department: Department }[]>([]);
  const cats = ROUTE_CATS[dep];
  const items = picked.filter((p) => p.department === dep).map(({ testId, name, side }) => ({ name, ...(testId ? { testId } : {}), ...(side ? { side } : {}) }));
  return (
    <Sheet open onClose={onClose} title={`Send ${visit.patient_name} to`}>
      <div className="grid grid-cols-2 gap-2">
        {ORDERABLE.map((d) => (
          <button key={d} type="button" onClick={() => (setDep(d), setDoctorId(null))} aria-pressed={!doctorId && dep === d} className={`rounded-2xl px-4 py-3 text-left font-semibold ring-1 transition ${!doctorId && dep === d ? "bg-ink text-paper ring-ink" : "bg-card ring-rule hover:ring-ink"}`}>
            {DEPARTMENTS[d].en}
            <span className={`block text-xs font-normal ${!doctorId && dep === d ? "text-paper/60" : "text-muted"}`}>{DEPARTMENTS[d].hi}</span>
          </button>
        ))}
        {others.map((d) => (
          <button key={d.id} type="button" onClick={() => setDoctorId(d.id)} aria-pressed={doctorId === d.id} className={`rounded-2xl px-4 py-3 text-left font-semibold ring-1 transition ${doctorId === d.id ? "bg-ink text-paper ring-ink" : "bg-card ring-rule hover:ring-ink"}`}>
            {d.name}
            <span className={`block text-xs font-normal ${doctorId === d.id ? "text-paper/60" : "text-muted"}`}>{d.speciality || "Doctor"}</span>
          </button>
        ))}
      </div>
      {!doctorId && cats && (
        <div className="mt-4">
          <span className="label">Tests (optional)</span>
          {items.length > 0 && (
            <ul className="mb-2 space-y-1.5">
              {picked.map((p, n) =>
                p.department !== dep ? null : (
                  <li key={n} className="flex items-center justify-between gap-2 rounded-xl bg-paper px-3 py-2 text-sm">
                    <span className="min-w-0 font-semibold">{testLabel(p)}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      {p.sided && <SideChips value={p.side} onChange={(side) => setPicked(picked.map((x, j) => (j === n ? { ...x, side } : x)))} />}
                      <button type="button" className="text-faint hover:text-ember" onClick={() => setPicked(picked.filter((_, j) => j !== n))} aria-label={`Remove ${p.name}`}>
                        <Trash size={15} />
                      </button>
                    </span>
                  </li>
                ),
              )}
            </ul>
          )}
          <TestSearch inputClass="input" placeholder="Type a test name" onlyCategories={cats} exclude={picked.filter((p) => !p.sided && p.testId).map((p) => p.testId!)} onPick={(t) => setPicked([...picked, { testId: t.id, name: t.name, sided: t.sided, department: dep }])} onFree={(name) => setPicked([...picked, { name, department: dep }])} />
        </div>
      )}
      <textarea className="input mt-4 min-h-20" placeholder="What to do (from the doctor's note)" value={note} onChange={(e) => setNote(e.target.value)} />
      <button
        type="button"
        className="btn btn-ember mt-4 w-full"
        onClick={async () => {
          try {
            await post(`/visits/${visit.id}/route`, doctorId ? { doctorId, instructions: note || undefined } : { department: dep, instructions: note || undefined, ...(items.length ? { items } : {}) });
            toast(`File sent to ${doctorId ? others.find((d) => d.id === doctorId)?.name : DEPARTMENTS[dep].en}`);
            onDone();
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), "error");
          }
        }}
      >
        Send file to {doctorId ? others.find((d) => d.id === doctorId)?.name : DEPARTMENTS[dep].en}
      </button>
      <p className="mt-3 text-xs text-faint">Current step: {visit.stage ? STAGE_LABELS[visit.stage].en : "—"}</p>
    </Sheet>
  );
}


/** A test chip on the desk: remove it (with a reason) or send it to another department. */
function TaskChipSheet({ task, visit, onClose, onDone }: { task: Task; visit: Visit; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<"remove" | "move" | null>(null);
  if (mode) return <TaskFixSheet task={task} patientName={visit.patient_name} mode={mode} onClose={onClose} onDone={onDone} />;
  const label = taskItems(task).length ? taskItems(task).map(itemLabel).join(", ") : task.instructions || DEPARTMENTS[task.department].en;
  return (
    <Sheet open onClose={onClose} title={`${DEPARTMENTS[task.department].en} · ${visit.patient_name}`}>
      <p className="text-sm text-muted">{label}</p>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button type="button" className="btn btn-ghost" onClick={() => setMode("move")}>
          Another department
        </button>
        <button type="button" className="btn btn-ghost text-ember-deep" onClick={() => setMode("remove")}>
          <Trash size={16} /> Remove test
        </button>
      </div>
    </Sheet>
  );
}

/** Undo a wrong "done" (the technician pressed it by mistake). Needs a reason; kept in the audit log. */
function ReopenSheet({ task, visit, onClose, onDone }: { task: Task; visit: Visit; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const label = taskItems(task).length ? taskItems(task).map(itemLabel).join(", ") : task.instructions || DEPARTMENTS[task.department].en;
  return (
    <Sheet open onClose={onClose} title={`Reopen · ${visit.patient_name}`}>
      <p className="text-sm text-muted">
        <b className="text-ink">{DEPARTMENTS[task.department].en}</b> · {label}
        {task.amount != null ? ` · ₹${task.amount}` : ""} · marked {task.status === "awaiting_report" ? "sample taken" : "done"}
        {task.done_name ? ` by ${task.done_name}` : ""}
      </p>
      <p className="mt-2 text-sm">It goes back to the department as “in progress”, and the patient goes back to that step.</p>
      <input className="input mt-4" placeholder="Reason (required), e.g. pressed done by mistake" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoFocus />
      <button
        type="button"
        disabled={busy || reason.trim().length < 3}
        className="btn btn-ember mt-4 w-full"
        onClick={async () => {
          setBusy(true);
          try {
            await post(`/tasks/${task.id}/reopen`, { reason: reason.trim() });
            toast("Reopened");
            onDone();
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), "error");
          } finally {
            setBusy(false);
          }
        }}
      >
        Reopen
      </button>
    </Sheet>
  );
}

/**
 * Close a visit without a bill. When tests or medicines were charged, only
 * the admin may do it, and the reason goes in the audit log.
 */
export function CompleteSheet({ visit, onClose, onDone }: { visit: Visit; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { user } = useAuth();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const charged = visit.tasks.filter((t) => FINISHED.includes(t.status) && (t.amount ?? 0) > 0);
  const total = charged.reduce((s, t) => s + (t.amount ?? 0), 0);
  const blocked = charged.length > 0 && user?.role !== "admin";
  return (
    <Sheet open onClose={onClose} title={`Complete without bill · ${visit.patient_name}`}>
      {charged.length > 0 ? (
        <div className="rounded-2xl bg-amber-soft p-3 text-sm text-amber">
          <p className="flex items-center gap-2 font-semibold">
            <Warning size={16} /> ₹{total.toLocaleString("en-IN")} of work is not billed
          </p>
          <p className="mt-1">{charged.map((t) => `${t.kind === "consult" ? t.title : DEPARTMENTS[t.department].en} ₹${t.amount}`).join(", ")}</p>
          {blocked && <p className="mt-1">Only the admin can close it without a bill. Use Bill & complete instead.</p>}
        </div>
      ) : (
        <p className="text-sm text-muted">Use this only when nothing is charged (for example a free review).</p>
      )}
      {!blocked && <input className="input mt-4" placeholder={charged.length ? "Reason (required)" : "Reason (optional)"} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoFocus />}
      <button
        type="button"
        disabled={busy || blocked || (charged.length > 0 && reason.trim().length < 3)}
        className="btn btn-ember mt-4 w-full"
        onClick={async () => {
          setBusy(true);
          try {
            await post(`/visits/${visit.id}/complete`, { force: true, ...(reason.trim() ? { reason: reason.trim() } : {}) });
            toast("Visit completed");
            onDone();
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), "error");
          } finally {
            setBusy(false);
          }
        }}
      >
        Complete without bill
      </button>
    </Sheet>
  );
}
