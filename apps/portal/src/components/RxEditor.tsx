/**
 * The doctor's prescription pad. It is the clinic letterhead with the body
 * made editable: whatever the doctor types lands on the page exactly where it
 * will be printed. Saves itself while typing; "Sign" freezes it, numbers it,
 * sends it to the patient on WhatsApp and (optionally) prints at reception.
 */
import { addDays, istNow, type Department } from "@dsp/shared";
import { RxLabel, RxPaper, RxSymbol, doseHi, type RxData, type RxDoc, type RxInvestigation, type RxMedicine } from "@dsp/ui";
import { ArrowCounterClockwise, CheckCircle, Copy, Plus, Printer, SealCheck, Trash, WhatsappLogo } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes } from "react";
import { get, post, put } from "../lib/api";
import { Toggle } from "./ui";

type Loaded = { rx: RxDoc & { updatedAt?: string }; liveVitals: Record<string, string>; previous: { id: string; number: string | null; signedAt: string | null; data: RxData } | null };
type Suggestion = { name: string; dose: string | null; timing: string | null; duration: string | null };

export const DOSES = ["1-0-1", "1-0-0", "0-0-1", "1-1-1", "0-1-0", "½-0-½", "SOS"];
export const TIMINGS = ["After food", "Before food", "Empty stomach", "At bedtime"];
export const DURATIONS = ["5 days", "7 days", "10 days", "15 days", "1 month", "3 months"];
const TEST_DEPTS: { key: Department | ""; label: string }[] = [
  { key: "xray", label: "X-ray (here)" },
  { key: "pathology", label: "Lab (here)" },
  { key: "neuro", label: "NCV/EMG/EEG (here)" },
  { key: "physio", label: "Physio (here)" },
  { key: "daycare", label: "Day-care (here)" },
  { key: "", label: "Outside" },
];
const VITAL_KEYS = ["BP", "Pulse", "SpO2", "Temp", "Wt", "Sugar"];

/** Best guess of which in-house department does a test, from its name. */
export function guessDept(name: string): Department | null {
  const n = name.toLowerCase();
  if (/x-?ray|\bxr\b|skiagram/.test(n)) return "xray";
  if (/\bncv\b|\bemg\b|\beeg\b|nerve conduction|\bvep\b|\bbera\b/.test(n)) return "neuro";
  if (/\bmri\b|\bct\b|\bpet\b|usg|ultra|doppler|angio/.test(n)) return null;
  if (/physio|traction|ift|tens|exercise/.test(n)) return "physio";
  if (/inj|infusion|drip|nebul/.test(n)) return "daycare";
  return "pathology";
}

export function useRxEditor(visitId: string) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [data, setData] = useState<RxData | null>(null);
  const [status, setStatus] = useState("new");
  const [number, setNumber] = useState<string | null>(null);
  const [rxId, setRxId] = useState("");
  const [save, setSave] = useState<"idle" | "dirty" | "saving" | "saved" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<RxData | null>(null);
  const inflight = useRef<Promise<unknown> | null>(null);
  const [waMode, setWaMode] = useState<"auto" | "now" | "off">("auto");
  const sendWhatsApp = waMode !== "off";
  const [printAtReception, setPrintAtReception] = useState(true);

  const load = useCallback(async () => {
    try {
      const r = await get<Loaded>(`/visits/${visitId}/prescription`);
      setLoaded(r);
      setData(r.rx.data);
      latest.current = r.rx.data;
      setStatus(r.rx.status);
      setNumber(r.rx.number);
      setRxId(r.rx.id);
      setSave("idle");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [visitId]);
  useEffect(() => {
    load();
    return () => clearTimeout(timer.current);
  }, [load]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (inflight.current) await inflight.current.catch(() => {});
    const d = latest.current;
    if (!d) return;
    setSave("saving");
    const p = put<{ id: string; status: string }>(`/visits/${visitId}/prescription`, d);
    inflight.current = p;
    try {
      const r = await p;
      setRxId(r.id);
      setStatus(r.status);
      // Typing continued while saving: keep it marked dirty.
      setSave(latest.current === d ? "saved" : "dirty");
    } catch (e) {
      setSave("error");
      throw e;
    } finally {
      inflight.current = null;
    }
  }, [visitId]);

  const update = useCallback(
    (fn: (d: RxData) => RxData) => {
      setData((d) => {
        if (!d) return d;
        const next = fn(d);
        latest.current = next;
        return next;
      });
      setSave("dirty");
      setStatus((s) => (s === "final" ? "draft" : s));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => flush().catch(() => {}), 900);
    },
    [flush],
  );

  const isEmpty = !data || (!data.medicines.length && !data.investigations.length && !data.advice.trim() && !data.diagnosis.trim());
  const needsSign = !isEmpty && (status !== "final" || save === "dirty" || save === "saving");

  const sign = useCallback(
    async () => {
      if (save === "dirty" || save === "saving" || status === "new") await flush();
      const r = await post<{ id: string; number: string; whatsapp: string | null }>(`/visits/${visitId}/prescription/sign`, { whatsapp: waMode, printAtReception });
      setStatus("final");
      setNumber(r.number);
      setRxId(r.id);
      setSave("saved");
      return r;
    },
    [flush, save, status, visitId, waMode, printAtReception],
  );

  const doc: RxDoc | null = loaded && data ? { ...loaded.rx, data, status, number, id: rxId } : null;
  return { loaded, doc, data, update, status, number, rxId, save, error, sign, flush, isEmpty, needsSign, reload: load, sendWhatsApp, waMode, setWaMode, printAtReception, setPrintAtReception };
}
export type RxEditorState = ReturnType<typeof useRxEditor>;

/** Textarea that grows with its text, styled like writing on the pad. */
function Grow({ className = "", ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [p.value]);
  return <textarea ref={ref} rows={1} {...p} className={`rx-in resize-none overflow-hidden ${className}`} />;
}

function Chips({ options, value, onPick }: { options: string[]; value: string; onPick: (v: string) => void }) {
  return (
    <span className="flex flex-wrap gap-[0.3em]">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(value === o ? "" : o)}
          className={`rounded-full px-[0.6em] py-[0.1em] text-[0.74em] font-semibold ring-1 transition ${value === o ? "bg-[#2b3f6c] text-white ring-[#2b3f6c]" : "bg-white text-[#2b3f6c] ring-[#c9d0de] hover:ring-[#2b3f6c]"}`}
        >
          {o}
        </button>
      ))}
    </span>
  );
}

function MedicineRow({ m, i, onChange, onRemove, active, onFocus }: { m: RxMedicine; i: number; onChange: (m: RxMedicine) => void; onRemove: () => void; active: boolean; onFocus: () => void }) {
  const set = (k: keyof RxMedicine) => (v: string) => onChange({ ...m, [k]: v });
  const hi = doseHi(m.dose);
  return (
    <li className={`group grid grid-cols-[1.6em_1fr_auto] rounded-[0.5em] py-[0.2em] text-[0.98em] ${active ? "bg-[#f4f6fb]" : ""}`} onFocus={onFocus}>
      <span className="pt-[0.25em] tabular-nums text-[#5b6478]">{i + 1}.</span>
      <span className="min-w-0 space-y-[0.2em] pr-[0.4em]">
        <input className="rx-in font-semibold" value={m.name} onChange={(e) => set("name")(e.target.value)} aria-label={`Medicine ${i + 1}`} />
        <span className="grid grid-cols-[6.5em_1fr_6.5em] gap-[0.5em]">
          <input className="rx-in text-[0.9em] tabular-nums" placeholder="Dose" value={m.dose} onChange={(e) => set("dose")(e.target.value)} aria-label="Dose" />
          <input className="rx-in text-[0.9em]" placeholder="When" value={m.timing} onChange={(e) => set("timing")(e.target.value)} aria-label="When to take" />
          <input className="rx-in text-[0.9em]" placeholder="For" value={m.duration} onChange={(e) => set("duration")(e.target.value)} aria-label="Duration" />
        </span>
        {active && (
          <span className="no-print block space-y-[0.3em] pt-[0.2em]">
            <Chips options={DOSES} value={m.dose} onPick={set("dose")} />
            <Chips options={TIMINGS} value={m.timing} onPick={set("timing")} />
            <Chips options={DURATIONS} value={m.duration} onPick={set("duration")} />
          </span>
        )}
        <input
          className="rx-in text-[0.85em] text-[#5b6478]"
          style={{ fontFamily: '"Tiro Devanagari Hindi", "Mukta", serif' }}
          placeholder={hi ? `${hi} · note (optional)` : "Note for the patient (optional)"}
          value={m.instructions}
          onChange={(e) => set("instructions")(e.target.value)}
          aria-label="Instructions"
        />
      </span>
      <button type="button" tabIndex={-1} onClick={onRemove} className="no-print self-start rounded-full p-[0.35em] text-[#9aa3b5] opacity-60 hover:bg-[#fde8e2] hover:text-[#c9432a] group-hover:opacity-100" aria-label={`Remove ${m.name}`}>
        <Trash size={15} />
      </button>
    </li>
  );
}

function AddMedicine({ onAdd }: { onAdd: (m: RxMedicine) => void }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<Suggestion[]>([]);
  const [hi, setHi] = useState(0);
  useEffect(() => {
    if (q.trim().length < 2) {
      setList([]);
      return;
    }
    const t = setTimeout(() => {
      get<{ medicines: Suggestion[] }>(`/prescriptions/medicines?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setList(r.medicines);
          setHi(0);
        })
        .catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  const add = (s?: Suggestion) => {
    const name = (s?.name ?? q).trim();
    if (!name) return;
    onAdd({ name, dose: s?.dose ?? "", timing: s?.timing ?? "", duration: s?.duration ?? "", instructions: "" });
    setQ("");
    setList([]);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHi((h) => Math.min(h + 1, list.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHi((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      add(list[hi]);
    } else if (e.key === "Escape") setList([]);
  };
  return (
    <div className="no-print relative mt-[0.6em] grid grid-cols-[1.6em_1fr]">
      <Plus size={14} className="mt-[0.35em] text-[#9aa3b5]" />
      <div>
        <input className="rx-in rx-add" placeholder="Type a medicine and press Enter" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} onBlur={() => setTimeout(() => setList([]), 150)} aria-label="Add medicine" role="combobox" aria-expanded={list.length > 0} aria-autocomplete="list" />
        {list.length > 0 && (
          <ul role="listbox" className="absolute right-0 left-[1.6em] z-30 mt-1 max-h-72 overflow-auto rounded-xl bg-white p-1 text-[0.9em] shadow-xl ring-1 ring-black/10">
            {list.map((s, i) => (
              <li key={s.name} role="option" aria-selected={i === hi}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(s)} onMouseEnter={() => setHi(i)} className={`w-full rounded-lg px-3 py-1.5 text-left ${i === hi ? "bg-[#eef1f8]" : ""}`}>
                  <span className="font-semibold">{s.name}</span>
                  <span className="ml-2 text-[0.85em] text-[#5b6478]">{[s.dose, s.timing, s.duration].filter(Boolean).join(" · ")}</span>
                </button>
              </li>
            ))}
            <li className="px-3 py-1 text-[0.75em] text-[#9aa3b5]">From your earlier prescriptions · Enter to pick</li>
          </ul>
        )}
      </div>
    </div>
  );
}

function Investigations({ list, onChange }: { list: RxInvestigation[]; onChange: (l: RxInvestigation[]) => void }) {
  const [q, setQ] = useState("");
  const add = () => {
    const name = q.trim();
    if (!name) return;
    onChange([...list, { name, department: guessDept(name) as RxInvestigation["department"] }]);
    setQ("");
  };
  return (
    <div>
      <RxLabel>Investigations</RxLabel>
      <ul className="mt-[0.3em] space-y-[0.3em] text-[0.9em]">
        {list.map((t, i) => (
          <li key={i} className="group grid grid-cols-[0.8em_1fr_auto] items-center gap-x-[0.3em]">
            <span className="text-[#5b6478]">•</span>
            <input className="rx-in min-w-0" value={t.name} onChange={(e) => onChange(list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} aria-label={`Investigation ${i + 1}`} />
            <select
              className="no-print col-start-2 row-start-2 justify-self-start rounded-md border-0 bg-[#eef1f8] py-[0.1em] pr-[1.4em] pl-[0.4em] text-[0.72em] font-semibold text-[#2b3f6c]"
              value={t.department ?? ""}
              onChange={(e) => onChange(list.map((x, j) => (j === i ? { ...x, department: (e.target.value || null) as RxInvestigation["department"] } : x)))}
              aria-label="Where"
            >
              {TEST_DEPTS.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.label}
                </option>
              ))}
            </select>
            <button type="button" tabIndex={-1} onClick={() => onChange(list.filter((_, j) => j !== i))} className="no-print col-start-3 row-start-1 text-[#9aa3b5] opacity-60 hover:text-[#c9432a] group-hover:opacity-100" aria-label={`Remove ${t.name}`}>
              <Trash size={13} />
            </button>
          </li>
        ))}
      </ul>
      <input
        className="rx-in rx-add no-print mt-[0.3em] text-[0.9em]"
        placeholder="+ Add test, Enter"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
        aria-label="Add investigation"
      />
    </div>
  );
}

/** The editable page body, laid out exactly like the printed one. */
function EditBody({ ed }: { ed: RxEditorState }) {
  const d = ed.data!;
  const [active, setActive] = useState<number | null>(null);
  const set = <K extends keyof RxData>(k: K) => (v: RxData[K]) => ed.update((x) => ({ ...x, [k]: v }));
  const today = istNow().date;
  const live = ed.loaded?.liveVitals ?? {};
  const vitalsDiffer = Object.keys(live).some((k) => live[k] !== d.vitals[k]);
  const field = (label: string, k: "complaints" | "history" | "examination" | "diagnosis", ph: string) => (
    <div>
      <RxLabel>{label}</RxLabel>
      <Grow className="mt-[0.2em] text-[0.9em]" placeholder={ph} value={d[k]} onChange={(e) => set(k)(e.target.value)} aria-label={label} />
    </div>
  );
  return (
    <div className="grid flex-1 grid-cols-[34%_1fr] gap-[5%] px-[6%] pt-[1.4em] pb-[1em]">
      <aside className="space-y-[1em] border-r border-[#d9dde6] pr-[1.2em]">
        {field("Chief complaints", "complaints", "Low back pain × 3 months…")}
        {field("History", "history", "DM, HTN, past surgery…")}
        <div>
          <div className="flex items-center justify-between">
            <RxLabel>Vitals</RxLabel>
            {vitalsDiffer && (
              <button type="button" className="no-print flex items-center gap-1 text-[0.68em] font-semibold text-[#2b3f6c] hover:underline" onClick={() => set("vitals")({ ...d.vitals, ...live })}>
                <ArrowCounterClockwise size={11} /> Today's
              </button>
            )}
          </div>
          <div className="mt-[0.3em] grid grid-cols-2 gap-x-[0.6em] gap-y-[0.2em] text-[0.85em] tabular-nums">
            {VITAL_KEYS.map((k) => (
              <label key={k} className="flex items-baseline gap-[0.3em]">
                <span className="shrink-0 text-[#5b6478]">{k}</span>
                <input className="rx-in min-w-0 font-semibold" value={d.vitals[k] ?? ""} onChange={(e) => set("vitals")({ ...d.vitals, [k]: e.target.value })} />
              </label>
            ))}
          </div>
        </div>
        {field("Examination", "examination", "SLR +ve at 40° (L)…")}
        {field("Diagnosis", "diagnosis", "PIVD L4-L5…")}
        <Investigations list={d.investigations} onChange={set("investigations")} />
      </aside>
      <section className="min-w-0">
        <RxSymbol />
        <ol className="mt-[0.6em] space-y-[0.5em]">
          {d.medicines.map((m, i) => (
            <MedicineRow
              key={i}
              m={m}
              i={i}
              active={active === i}
              onFocus={() => setActive(i)}
              onChange={(nm) => set("medicines")(d.medicines.map((x, j) => (j === i ? nm : x)))}
              onRemove={() => {
                set("medicines")(d.medicines.filter((_, j) => j !== i));
                setActive(null);
              }}
            />
          ))}
        </ol>
        <AddMedicine
          onAdd={(m) => {
            set("medicines")([...d.medicines, m]);
            setActive(d.medicines.length);
          }}
        />
        <div className="mt-[1.4em]">
          <RxLabel>Advice</RxLabel>
          <Grow className="mt-[0.2em] text-[0.92em]" placeholder="Hot fomentation, avoid forward bending, physio for 10 days…" value={d.advice} onChange={(e) => set("advice")(e.target.value)} aria-label="Advice" />
        </div>
        <div className="mt-[1.2em] flex flex-wrap items-center gap-[0.5em] text-[0.88em]">
          <span className="font-semibold text-[#2b3f6c]">Follow-up</span>
          <span className="no-print">
            <Chips options={["7 days", "15 days", "1 month"]} value={d.followupDate ? ({ [addDays(today, 7)]: "7 days", [addDays(today, 15)]: "15 days", [addDays(today, 30)]: "1 month" } as Record<string, string>)[d.followupDate] ?? "" : ""} onPick={(v) => set("followupDate")(v ? addDays(today, v === "7 days" ? 7 : v === "15 days" ? 15 : 30) : null)} />
          </span>
          <input type="date" className="rx-in !w-auto tabular-nums" value={d.followupDate ?? ""} min={today} onChange={(e) => set("followupDate")(e.target.value || null)} aria-label="Follow-up date" />
        </div>
      </section>
    </div>
  );
}

const SAVE_TEXT = { idle: "", dirty: "Typing…", saving: "Saving…", saved: "Saved", error: "Not saved, retrying on next change" } as const;

export function RxEditor({ ed, onSigned, toast }: { ed: RxEditorState; onSigned?: () => void; toast: (t: string, tone?: "ok" | "error" | "info") => void }) {
  const { sendWhatsApp: sendWa, waMode, setWaMode, printAtReception: print, setPrintAtReception: setPrint } = ed;
  const [busy, setBusy] = useState(false);
  if (ed.error) return <p className="card p-5 text-sm text-ember-deep">{ed.error}</p>;
  if (!ed.doc) return <div className="mx-auto aspect-[210/297] w-full max-w-[210mm] animate-pulse rounded bg-white/70" />;
  const prev = ed.loaded?.previous;

  async function sign() {
    setBusy(true);
    try {
      const r = await ed.sign();
      const wa = !sendWa ? "" : r.whatsapp === "sending" ? " · sent on WhatsApp" : r.whatsapp === "waiting" || !r.whatsapp ? " · WhatsApp goes when the visit is over" : ` · WhatsApp: ${r.whatsapp}`;
      toast(`Signed ${r.number}${print ? " · printing at reception" : ""}${wa}`, r.whatsapp && !["sending", "waiting"].includes(r.whatsapp) && sendWa ? "info" : "ok");
      onSigned?.();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="no-print mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm">
          {ed.status === "final" ? (
            <span className="chip bg-sage text-white">
              <SealCheck size={14} weight="fill" /> Signed · {ed.number}
            </span>
          ) : (
            <span className="chip bg-amber-soft text-amber">{ed.number ? `Edited · ${ed.number} needs signing again` : "Draft"}</span>
          )}
          <span className="text-faint">{SAVE_TEXT[ed.save]}</span>
        </p>
        <div className="flex flex-wrap gap-2">
          {prev && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                if (ed.data!.medicines.length && !confirm("Replace the medicines with the last prescription?")) return;
                ed.update((d) => ({ ...d, medicines: prev.data.medicines, advice: d.advice || prev.data.advice, diagnosis: d.diagnosis || prev.data.diagnosis }));
              }}
            >
              <Copy size={15} /> Repeat last Rx{prev.number ? ` (${prev.number})` : ""}
            </button>
          )}
          {ed.status === "final" && ed.rxId && (
            <a className="btn btn-ghost btn-sm" href={`/rx/${ed.rxId}?print=1`} target="_blank" rel="noreferrer">
              <Printer size={15} /> Print here
            </a>
          )}
        </div>
      </div>

      <RxPaper doc={ed.doc} grow>
        <EditBody ed={ed} />
      </RxPaper>

      <div className="no-print card mt-4 flex flex-wrap items-center justify-between gap-4 p-4">
        <div className="flex flex-wrap gap-x-6">
          <label className="flex items-center gap-3 py-2">
            <span className="font-medium">WhatsApp</span>
            <select className="input !min-h-10 !w-auto !py-1.5 text-sm" value={waMode} onChange={(e) => setWaMode(e.target.value as "auto" | "now" | "off")} aria-label="When to send on WhatsApp">
              <option value="auto">When the visit is over (auto)</option>
              <option value="now">Send now</option>
              <option value="off">Don't send</option>
            </select>
          </label>
          <Toggle checked={print} onChange={setPrint} label="Print at reception" />
        </div>
        <button type="button" className="btn btn-primary h-12 px-6" disabled={busy || ed.isEmpty || !ed.needsSign} onClick={sign}>
          {ed.status === "final" && !ed.needsSign ? (
            <>
              <CheckCircle size={18} weight="fill" /> Signed
            </>
          ) : (
            <>
              {sendWa ? <WhatsappLogo size={18} weight="fill" /> : <SealCheck size={18} weight="fill" />} {busy ? "Signing…" : "Sign prescription"}
            </>
          )}
        </button>
      </div>
    </div>
  );
}
