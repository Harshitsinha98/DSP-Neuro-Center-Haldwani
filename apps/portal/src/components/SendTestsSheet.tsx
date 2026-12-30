/**
 * Send a patient's file to Lotus Diagnostic (lab, X-ray, CT, MRI, ultrasound,
 * NCV/EMG/EEG) without a consultation, or add tests to today's visit.
 * Used from the patient search, the patient file and the front desk.
 *
 * import SendTestsSheet from "../components/SendTestsSheet";   (also a named export)
 *
 * Props:
 *   patient  { id, name, uid?, phone? }   the patient to send
 *   onClose  ()                            close without sending
 *   onDone   (result: SendTestsResult)     after a successful send; the sheet closes itself first
 *
 * API: POST /api/patients/:id/send-for-tests. When the patient already has an
 * open visit today the tests are added to it (tests already ordered are
 * skipped); otherwise a tests-only visit (token LAB-nn) is created.
 */
import { DEPARTMENTS, LAB_DEPARTMENTS, type Department } from "@dsp/shared";
import { Trash, Warning } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";
import { SideChips, TestSearch, testLabel, type Side } from "./TestPicker";
import { Field, Sheet, Toggle, useAsync, useToast } from "./ui";

export type SendTestsPatient = { id: string; name: string; uid?: string | null; phone?: string | null };
export type SendTestsResult = {
  appointmentId: string;
  token: string;
  date: string;
  created: boolean;
  tasks: { id: string; department: Department; title: string; items: { testId?: string; name: string; side?: Side }[] }[];
  skipped: string[];
};

type Picked = { testId?: string; name: string; side?: Side; sided?: boolean; department: Department };
type Doctor = { id: string; name: string; speciality: string; isPrimary: boolean };
const OUTSIDE = "__outside";

export function SendTestsSheet({ patient, onClose, onDone }: { patient: SendTestsPatient; onClose: () => void; onDone: (result: SendTestsResult) => void }) {
  const { user, can } = useAuth();
  const toast = useToast();
  const doctors = useAsync(() => get<{ doctors: Doctor[] }>("/doctors"), []);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [freeDept, setFreeDept] = useState<Department>("pathology");
  const [ref, setRef] = useState<string | null>(null);
  const [outside, setOutside] = useState("");
  const [note, setNote] = useState("");
  const [priority, setPriority] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<SendTestsResult | null>(null);

  const list = doctors.data?.doctors ?? [];
  // Default "referred by": the doctor sending it, else nobody chosen yet.
  const refValue = ref ?? (user && list.some((d) => d.id === user.id) ? user.id : "");
  const referredBy = refValue === OUTSIDE ? outside.trim() : list.find((d) => d.id === refValue)?.name ?? "";
  const groups = useMemo(() => LAB_DEPARTMENTS.map((d) => ({ department: d, items: picked.map((p, i) => ({ ...p, i })).filter((p) => p.department === d) })).filter((g) => g.items.length), [picked]);
  const noSide = picked.filter((p) => p.sided && !p.side);
  const set = (i: number, patch: Partial<Picked>) => setPicked(picked.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  async function send() {
    setBusy(true);
    try {
      const r = await post<SendTestsResult>(`/patients/${patient.id}/send-for-tests`, {
        items: picked.map(({ testId, name, side, department }) => ({ name, department, ...(testId ? { testId } : {}), ...(side ? { side } : {}) })),
        ...(referredBy ? { referredBy } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        priority,
      });
      const where = [...new Set(r.tasks.map((t) => DEPARTMENTS[t.department]?.en ?? t.department))];
      if (where.length) toast(`Sent to ${where.join(", ")} · token ${r.token}`);
      else toast("These tests were already ordered for today's visit", "info");
      setSent(r);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <Sheet open onClose={() => onDone(sent)} title="Sent for tests">
        <div className="space-y-4">
          <div className="rounded-2xl bg-sage-soft px-4 py-3">
            <p className="font-semibold">
              {patient.name} · token <span className="num">{sent.token}</span>
            </p>
            <p className="text-sm text-ink-2">{sent.created ? "New tests-only visit for today." : "Added to today's visit."}</p>
          </div>
          {sent.tasks.length > 0 && (
            <ul className="space-y-1 text-sm">
              {sent.tasks.map((t) => (
                <li key={t.id}>
                  <b>{DEPARTMENTS[t.department]?.en}</b>: {t.items.map(testLabel).join(", ")}
                </li>
              ))}
            </ul>
          )}
          {sent.skipped.length > 0 && <p className="text-sm text-muted">Already ordered, not added again: {sent.skipped.join(", ")}</p>}
          <div className="flex flex-wrap gap-2">
            {can("frontdesk.manage") && (
              <Link to="/desk" className="btn btn-ghost" onClick={() => onDone(sent)}>
                Open the desk
              </Link>
            )}
            <button type="button" className="btn btn-primary" onClick={() => onDone(sent)}>
              Done
            </button>
          </div>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet open onClose={onClose} title={`Send ${patient.name} for tests`} wide>
      <div className="space-y-5">
        {patient.uid && <p className="num -mt-2 text-sm text-muted">{patient.uid}</p>}
        <div>
          <span className="label">Tests</span>
          <TestSearch
            inputClass="input"
            placeholder="Type a test name, or pick a group"
            exclude={picked.filter((p) => !p.sided && p.testId).map((p) => p.testId!)}
            onPick={(t) => LAB_DEPARTMENTS.includes(t.department) && setPicked([...picked, { testId: t.id, name: t.name, sided: t.sided, department: t.department }])}
            onFree={(name) => setPicked([...picked, { name, department: freeDept }])}
          />
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span>A test typed by hand goes to</span>
            {LAB_DEPARTMENTS.map((d) => (
              <button key={d} type="button" onClick={() => setFreeDept(d)} aria-pressed={freeDept === d} className={`chip ${freeDept === d ? "!bg-ink !text-paper" : ""}`}>
                {DEPARTMENTS[d].en}
              </button>
            ))}
          </div>
        </div>

        {groups.length > 0 && (
          <div className="space-y-3">
            {groups.map((g) => (
              <div key={g.department}>
                <p className="text-xs font-semibold tracking-wide text-muted uppercase">{DEPARTMENTS[g.department].en}</p>
                <ul className="mt-1 space-y-1.5">
                  {g.items.map((p) => (
                    <li key={p.i} className="flex items-center justify-between gap-2 rounded-xl bg-paper px-3 py-2 text-sm">
                      <span className="min-w-0 font-semibold">{testLabel(p)}</span>
                      <span className="flex shrink-0 items-center gap-2">
                        {p.sided && <SideChips value={p.side} onChange={(side) => set(p.i, { side })} />}
                        <button type="button" className="text-faint hover:text-ember" onClick={() => setPicked(picked.filter((_, j) => j !== p.i))} aria-label={`Remove ${p.name}`}>
                          <Trash size={15} />
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        {noSide.length > 0 && (
          <p className="flex items-start gap-2 rounded-xl bg-amber-soft px-3 py-2 text-sm text-amber">
            <Warning size={18} className="mt-0.5 shrink-0" />
            <span>Choose Rt, Lt or Both for: {noSide.map((p) => p.name).join(", ")}</span>
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Referred by">
            <select className="input" value={refValue} onChange={(e) => setRef(e.target.value)}>
              <option value="">— Not given —</option>
              {list.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.speciality ? ` · ${d.speciality}` : ""}
                </option>
              ))}
              <option value={OUTSIDE}>Outside doctor…</option>
            </select>
          </Field>
          {refValue === OUTSIDE && (
            <Field label="Outside doctor's name" hint="Printed on the Lotus Diagnostic invoice">
              <input className="input" value={outside} maxLength={120} placeholder="Dr. …" onChange={(e) => setOutside(e.target.value)} />
            </Field>
          )}
        </div>
        <Field label="Note for the technician (optional)">
          <textarea className="input min-h-16" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Toggle checked={priority} onChange={setPriority} label="Priority (emergency)" hint="Marks the visit as an emergency" />

        <button type="button" className="btn btn-ember w-full" disabled={busy || picked.length === 0 || (refValue === OUTSIDE && !outside.trim())} onClick={send}>
          {busy ? "Sending…" : picked.length ? `Send ${picked.length} test${picked.length > 1 ? "s" : ""}` : "Add a test to send"}
        </button>
      </div>
    </Sheet>
  );
}

export default SendTestsSheet;
