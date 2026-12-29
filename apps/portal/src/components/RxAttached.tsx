/** The signed digital prescription as departments see it: the part they act on, plus the full page. */
import { DEPARTMENTS, type Department } from "@dsp/shared";
import { RxPaper, allergyIsAlert, doseHi, investigationLabel, type RxDoc } from "@dsp/ui";
import { ArrowSquareOut, Prescription, Printer } from "@phosphor-icons/react";
import { useState } from "react";
import { get } from "../lib/api";
import { Sheet, Skeleton, useAsync } from "./ui";

export function RxSheet({ rxId, open, onClose }: { rxId: string; open: boolean; onClose: () => void }) {
  const rx = useAsync(() => (open ? get<{ rx: RxDoc }>(`/prescriptions/${rxId}`) : Promise.resolve(null)), [rxId, open]);
  return (
    <Sheet open={open} onClose={onClose} title={rx.data ? `Prescription ${rx.data.rx.number ?? ""}` : "Prescription"} wide>
      {rx.data ? <RxPaper doc={rx.data.rx} /> : <Skeleton className="aspect-[210/297]" />}
      <div className="mt-4 flex justify-end gap-2">
        <a className="btn btn-ghost btn-sm" href={`/rx/${rxId}`} target="_blank" rel="noreferrer">
          <ArrowSquareOut size={15} /> Open
        </a>
        <a className="btn btn-primary btn-sm" href={`/rx/${rxId}?print=1`} target="_blank" rel="noreferrer">
          <Printer size={15} /> Print
        </a>
      </div>
    </Sheet>
  );
}

export function RxAttached({ rxId, department }: { rxId: string; department: Department }) {
  const [open, setOpen] = useState(false);
  const rx = useAsync(() => get<{ rx: RxDoc }>(`/prescriptions/${rxId}`), [rxId]);
  const d = rx.data?.rx.data;
  const tests = d?.investigations.filter((t) => department === "pharmacy" || t.department === department) ?? [];
  return (
    <div className="rounded-2xl bg-paper-2 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <Prescription size={18} weight="fill" className="shrink-0 text-ember" /> <span>Digital prescription {rx.data?.rx.number && <span className="num block text-xs font-normal text-muted">{rx.data.rx.number} · {rx.data.rx.doctorName}</span>}</span>
        </p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>
          View full
        </button>
      </div>
      {!d ? (
        <Skeleton className="mt-3 h-20" />
      ) : department === "pharmacy" ? (
        <ol className="mt-3 space-y-2">
          {d.medicines.map((m, i) => (
            <li key={i} className="grid grid-cols-[1.5rem_1fr] rounded-xl bg-card px-3 py-2.5">
              <span className="num text-muted">{i + 1}.</span>
              <span>
                <span className="block font-semibold">{m.name}</span>
                <span className="block text-sm text-ink-2">{[m.dose, m.timing, m.duration && `× ${m.duration}`].filter(Boolean).join(" · ")}</span>
                {(doseHi(m.dose) || m.instructions) && <span className="block text-sm text-muted">{[doseHi(m.dose), m.instructions].filter(Boolean).join(" · ")}</span>}
              </span>
            </li>
          ))}
          {d.medicines.length === 0 && <li className="text-sm text-faint">No medicines on this prescription.</li>}
        </ol>
      ) : (
        <ul className="mt-3 space-y-1.5">
          {tests.map((t, i) => (
            <li key={i} className="rounded-xl bg-card px-3 py-2 font-semibold">
              {investigationLabel(t)}
            </li>
          ))}
          {tests.length === 0 && <li className="text-sm text-faint">No {DEPARTMENTS[department].en} test written on the prescription. Follow the doctor's instruction above.</li>}
        </ul>
      )}
      {d?.diagnosis && <p className="mt-3 text-sm text-muted">Diagnosis: {d.diagnosis}</p>}
      {allergyIsAlert(d?.allergies) && <p className="mt-2 rounded-xl bg-ember-soft px-3 py-2 text-sm font-semibold text-ember-deep">Drug allergy: {d!.allergies}</p>}
      <RxSheet rxId={rxId} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
