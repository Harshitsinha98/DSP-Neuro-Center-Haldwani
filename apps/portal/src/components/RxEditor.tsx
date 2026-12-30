/**
 * The doctor's prescription pad. It is the clinic letterhead with the body
 * made editable: whatever the doctor types lands on the page exactly where it
 * will be printed. Saves itself while typing; "Sign" freezes it, numbers it,
 * sends it to the patient on WhatsApp and (optionally) prints at reception.
 */
import { addDays, istNow, type Department } from "@dsp/shared";
import { RxBookQr, RxLabel, RxPaper, RxSymbol, RxTriangle, allergyIsAlert, showBookQr, bmiOf, doseHi, type RxData, type RxDoc, type RxInvestigation, type RxMedicine } from "@dsp/ui";
import { ArrowCounterClockwise, CheckCircle, Copy, Plus, Printer, SealCheck, Trash, WhatsappLogo } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes } from "react";
import { ApiError, del, get, post, put } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useBusy } from "../lib/busy";
import { Toggle, useDialog } from "./ui";
import { SideChips, TestSearch, useTests } from "./TestPicker";

type PastRx = { id: string; number: string | null; signedAt: string | null; date?: string; doctorName?: string; data: RxData };
type Loaded = { rx: RxDoc & { updatedAt?: string }; liveVitals: Record<string, string>; previous: PastRx | null; history?: PastRx[]; sameVisit?: PastRx[] };
type Suggestion = { name: string; dose: string | null; timing: string | null; duration: string | null; itemId?: string | null; stock?: number | null; generic?: string; source?: "mine" | "stock" | "clinic" | "common" };
type Phrase = { text: string; source: "mine" | "common" };
type PhraseField = "complaints" | "history" | "medicationHistory" | "allergies" | "personalHistory" | "examination" | "diagnosis" | "advice" | "investigation";

/** Same medicine? Compares names without "Tab."/"Cap." and spacing. */
export const medKey = (n: string) => n.toLowerCase().replace(/^(tab|cap|syp|syr|inj|susp|oint|gel|drops?)\.?\s+/, "").replace(/\s+/g, " ").trim();

export const DOSES = ["1-0-1", "1-0-0", "0-0-1", "1-1-1", "0-1-0", "½-0-½", "SOS"];
export const TIMINGS = ["After food", "Before food", "Empty stomach", "At bedtime"];
export const DURATIONS = ["5 days", "7 days", "10 days", "15 days", "1 month", "3 months"];
const TEST_DEPTS: { key: Department | ""; label: string }[] = [
  { key: "pathology", label: "Lab · Lotus (here)" },
  { key: "xray", label: "X-ray (here)" },
  { key: "ct", label: "CT (here)" },
  { key: "mri", label: "MRI (here)" },
  { key: "usg", label: "USG (here)" },
  { key: "neuro", label: "NCV/EMG/EEG (here)" },
  { key: "physio", label: "Physio (here)" },
  { key: "daycare", label: "Day-care (here)" },
  { key: "", label: "Outside" },
];
const VITAL_KEYS = ["BP", "Pulse", "SpO2", "Temp", "Wt", "Ht", "Sugar"];

/** Best guess of which in-house department does a test, from its name. */
export function guessDept(name: string): Department | null {
  const n = name.toLowerCase();
  if (/x-?ray|\bxr\b|skiagram/.test(n)) return "xray";
  if (/\bncv\b|\bemg\b|\beeg\b|nerve conduction|\bvep\b|\bbera\b/.test(n)) return "neuro";
  if (/\bmri\b|\bmr\b/.test(n)) return "mri";
  if (/\bn?ct\b|\bcect\b|\bncct\b|\bhrct\b/.test(n)) return "ct";
  if (/usg|ultra|sonograph|doppler/.test(n)) return "usg";
  if (/\bpet\b|angio/.test(n)) return null;
  if (/physio|traction|ift|tens|exercise/.test(n)) return "physio";
  if (/inj|infusion|drip|nebul/.test(n)) return "daycare";
  return "pathology";
}

/** Retry delays after a failed save (ms); the last one repeats. */
const RETRY_MS = [2_000, 5_000, 15_000, 30_000];
/** Worth trying again by itself: no network, server trouble, timeouts. Not a refusal (403, 422…). */
const retryable = (e: unknown) => !(e instanceof ApiError) || e.status >= 500 || e.status === 408 || e.status === 429 || e.status === 401;

type LocalDraft = { data: RxData; at: number };
const draftKey = (visitId: string, who: string) => `dsp.rxdraft.${visitId}.${who}`;
function readDraft(key: string): LocalDraft | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as LocalDraft | null;
    return v && v.data && typeof v.at === "number" ? v : null;
  } catch {
    return null;
  }
}

/**
 * State of one prescription pad. Saves 0.9 s after typing stops; a failed
 * save retries by itself (2 s, 5 s, 15 s, then every 30 s) while the page is
 * open. Every change is also kept in this browser (localStorage) until the
 * server has it, so a closed tab or a dead connection loses nothing: on the
 * next open the doctor is offered "Restore unsaved changes".
 */
export function useRxEditor(visitId: string, editRxId?: string, asDoctor?: string) {
  const { user } = useAuth();
  const q = editRxId ? `?rx=${encodeURIComponent(editRxId)}` : asDoctor ? `?as=${encodeURIComponent(asDoctor)}` : "";
  const key = draftKey(visitId, editRxId ?? asDoctor ?? user?.id ?? "me");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [data, setData] = useState<RxData | null>(null);
  const [status, setStatus] = useState("new");
  const [number, setNumber] = useState<string | null>(null);
  const [rxId, setRxId] = useState("");
  const [save, setSaveState] = useState<"idle" | "dirty" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restore, setRestore] = useState<LocalDraft | null>(null);
  const [long, setLong] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<RxData | null>(null);
  const inflight = useRef<Promise<unknown> | null>(null);
  const saveRef = useRef(save);
  const retryN = useRef(0);
  const [waMode, setWaMode] = useState<"auto" | "now" | "off">("auto");
  const sendWhatsApp = waMode !== "off";
  const [printAtReception, setPrintAtReception] = useState(true);
  const setSave = (v: typeof save) => {
    saveRef.current = v;
    setSaveState(v);
  };

  const load = useCallback(async () => {
    try {
      const r = await get<Loaded>(`/visits/${visitId}/prescription${q}`);
      setLoaded(r);
      setData(r.rx.data);
      latest.current = r.rx.data;
      setStatus(r.rx.status);
      setNumber(r.rx.number);
      setRxId(r.rx.id);
      setSave("idle");
      // A copy in this browser that the server never got (and is newer than the server's)?
      const local = readDraft(key);
      const serverAt = r.rx.status === "new" ? 0 : Date.parse(r.rx.updatedAt ?? "") || 0;
      if (local && local.at > serverAt && JSON.stringify(local.data) !== JSON.stringify(r.rx.data)) setRestore(local);
      else if (local) localStorage.removeItem(key);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [visitId, q, key]);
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
    const p = put<{ id: string; status: string }>(`/visits/${visitId}/prescription${q}`, d);
    inflight.current = p;
    try {
      const r = await p;
      setRxId(r.id);
      setStatus(r.status);
      retryN.current = 0;
      setSaveError(null);
      // Typing continued while saving: keep it marked dirty (its own save is already queued).
      if (latest.current === d) {
        setSave("saved");
        localStorage.removeItem(key);
      } else setSave("dirty");
    } catch (e) {
      setSave("error");
      setSaveError(e instanceof Error ? e.message : String(e));
      if (retryable(e)) {
        const wait = RETRY_MS[Math.min(retryN.current, RETRY_MS.length - 1)]!;
        retryN.current++;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => flush().catch(() => {}), wait);
      }
      throw e;
    } finally {
      inflight.current = null;
    }
  }, [visitId, q, key]);

  const update = useCallback(
    (fn: (d: RxData) => RxData) => {
      setData((d) => {
        if (!d) return d;
        const next = fn(d);
        latest.current = next;
        try {
          localStorage.setItem(key, JSON.stringify({ data: next, at: Date.now() } satisfies LocalDraft));
        } catch {
          // Storage full or blocked: the server copy still saves.
        }
        return next;
      });
      setRestore(null);
      setSave("dirty");
      setStatus((s) => (s === "final" ? "draft" : s));
      clearTimeout(timer.current);
      retryN.current = 0;
      timer.current = setTimeout(() => flush().catch(() => {}), 900);
    },
    [flush, key],
  );

  const restoreDraft = useCallback(() => {
    const r = restore;
    if (r) update(() => r.data);
  }, [restore, update]);
  const discardDraft = useCallback(() => {
    localStorage.removeItem(key);
    setRestore(null);
  }, [key]);

  // Warn before closing the tab with work the server doesn't have yet.
  const unsaved = save === "dirty" || save === "saving" || save === "error";
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [unsaved]);
  useBusy(unsaved);

  const isEmpty = !data || (!data.medicines.length && !data.investigations.length && !data.advice.trim() && !data.diagnosis.trim());
  const needsSign = !isEmpty && (status !== "final" || unsaved);

  const sign = useCallback(
    async () => {
      // Whatever is on the pad must be on the server first; a failed save stops the signing.
      const s = saveRef.current;
      if ((s !== "saved" && s !== "idle") || status === "new") await flush();
      const r = await post<{ id: string; number: string; whatsapp: string | null }>(`/visits/${visitId}/prescription/sign${q}`, { whatsapp: waMode, printAtReception });
      setStatus("final");
      setNumber(r.number);
      setRxId(r.id);
      setSave("saved");
      localStorage.removeItem(key);
      return r;
    },
    [flush, status, visitId, q, waMode, printAtReception, key],
  );

  const doc: RxDoc | null = loaded && data ? { ...loaded.rx, data, status, number, id: rxId } : null;
  return { loaded, doc, data, update, status, number, rxId, save, saveError, error, sign, flush, isEmpty, needsSign, reload: load, sendWhatsApp, waMode, setWaMode, printAtReception, setPrintAtReception, restore, restoreDraft, discardDraft, long, setLong };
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

/**
 * Pad field with suggestions for the line being typed: the doctor's own
 * earlier lines first, then common ones. Enter or Tab picks; Esc closes.
 * On the diagnosis line, saved prescription sets are offered too.
 */
function SuggestText({ field, value, onChange, single = false, onTemplate, onEnter, className = "", ...rest }: { field: PhraseField; value: string; onChange: (v: string) => void; single?: boolean; onTemplate?: (id: string, name: string) => void; onEnter?: () => void; className?: string; placeholder?: string; "aria-label"?: string }) {
  const [list, setList] = useState<Phrase[]>([]);
  const [sets, setSets] = useState<{ id: string; name: string }[]>([]);
  const [hi, setHi] = useState(0);
  const [focus, setFocus] = useState(false);
  const line = value.split("\n").pop() ?? "";
  useEffect(() => {
    if (!focus || line.trim().length < 2) {
      setList([]);
      setSets([]);
      return;
    }
    const t = setTimeout(() => {
      get<{ phrases: Phrase[]; templates: { id: string; name: string }[] }>(`/prescriptions/phrases?field=${field}&q=${encodeURIComponent(line.trim().slice(0, 30))}`)
        .then((r) => {
          setList(r.phrases.filter((p) => p.text.toLowerCase() !== line.trim().toLowerCase()));
          setSets(r.templates ?? []);
          setHi(0);
        })
        .catch(() => {});
    }, 180);
    return () => clearTimeout(t);
  }, [line, focus, field]);
  const total = sets.length + list.length;
  const pick = (n: number) => {
    if (n < sets.length) {
      const t = sets[n]!;
      onTemplate?.(t.id, t.name);
    } else {
      const p = list[n - sets.length];
      if (!p) return;
      const before = value.slice(0, value.length - line.length);
      onChange(before + p.text);
    }
    setList([]);
    setSets([]);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (total && e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(h + 1, total - 1)));
    else if (total && e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
    else if (total && (e.key === "Enter" || e.key === "Tab")) (e.preventDefault(), pick(hi));
    else if (e.key === "Escape") (setList([]), setSets([]));
    else if (single && e.key === "Enter") (e.preventDefault(), onEnter?.());
  };
  const common = { value, onKeyDown, onFocus: () => setFocus(true), onBlur: () => setTimeout(() => setFocus(false), 150), "aria-autocomplete": "list" as const, ...rest };
  return (
    <div className="relative">
      {single ? <input className={`rx-in ${className}`} onChange={(e) => onChange(e.target.value)} {...common} /> : <Grow className={className} onChange={(e) => onChange(e.target.value)} {...common} />}
      {focus && total > 0 && (
        <ul role="listbox" className="no-print absolute inset-x-0 z-30 mt-1 max-h-64 overflow-auto rounded-xl bg-white p-1 text-[0.86em] shadow-xl ring-1 ring-black/10">
          {sets.map((t, n) => (
            <li key={t.id} role="option" aria-selected={n === hi}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(n)} onMouseEnter={() => setHi(n)} className={`w-full rounded-lg px-3 py-1.5 text-left ${n === hi ? "bg-[#eef1f8]" : ""}`}>
                <span className="mr-1.5 rounded bg-[#2b3f6c] px-1.5 py-px text-[0.75em] font-bold text-white">SET</span>
                <b>{t.name}</b> <span className="text-[#5b6478]">· fill medicines, tests and advice</span>
              </button>
            </li>
          ))}
          {list.map((p, i) => {
            const n = i + sets.length;
            return (
              <li key={p.text} role="option" aria-selected={n === hi}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(n)} onMouseEnter={() => setHi(n)} className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left ${n === hi ? "bg-[#eef1f8]" : ""}`}>
                  <span>{p.text}</span>
                  {p.source === "mine" && <span className="text-[0.75em] text-[#9aa3b5]">yours</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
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

function MedicineRow({ m, i, onChange, onRemove, active, onFocus, before }: { m: RxMedicine; i: number; onChange: (m: RxMedicine) => void; onRemove: () => void; active: boolean; onFocus: () => void; before?: RxMedicine | null | false }) {
  const set = (k: keyof RxMedicine) => (v: string) => onChange({ ...m, [k]: v });
  // Compared with the last prescription: new, changed, or same.
  const change = before === false ? null : !before ? "new" : before.dose !== m.dose || before.duration !== m.duration || before.timing !== m.timing ? `was ${[before.dose, before.timing, before.duration].filter(Boolean).join(" · ") || "—"}` : null;
  const hi = doseHi(m.dose);
  return (
    <li className={`group grid grid-cols-[1.6em_1fr_auto] rounded-[0.5em] py-[0.2em] text-[0.98em] ${active ? "bg-[#f4f6fb]" : ""}`} onFocus={onFocus}>
      <span className="pt-[0.25em] tabular-nums text-[#5b6478]">{i + 1}.</span>
      <span className="min-w-0 space-y-[0.2em] pr-[0.4em]">
        <span className="flex items-center gap-[0.4em]">
          <input className="rx-in font-semibold" value={m.name} onChange={(e) => onChange({ ...m, name: e.target.value, itemId: undefined })} aria-label={`Medicine ${i + 1}`} />
          {change && <span className={`no-print shrink-0 rounded px-[0.4em] text-[0.7em] font-semibold whitespace-nowrap ${change === "new" ? "bg-[#e1eee7] text-[#2f6b55]" : "bg-[#fdf0d8] text-[#9a6a00]"}`}>{change}</span>}
        </span>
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
    onAdd({ name, dose: s?.dose ?? "", timing: s?.timing ?? "", duration: s?.duration ?? "", instructions: "", ...(s?.itemId ? { itemId: s.itemId } : {}) });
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
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(s)} onMouseEnter={() => setHi(i)} className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left ${i === hi ? "bg-[#eef1f8]" : ""}`}>
                  <span className="min-w-0">
                    <span className="font-semibold">{s.name}</span>
                    <span className="ml-2 text-[0.85em] text-[#5b6478]">{[s.dose, s.timing, s.duration].filter(Boolean).join(" · ") || s.generic}</span>
                  </span>
                  <span className="shrink-0 text-[0.75em]">
                    {s.stock != null ? <span className={`rounded px-1.5 py-px font-semibold ${s.stock > 0 ? "bg-[#e1eee7] text-[#2f6b55]" : "bg-[#fde8e2] text-[#c9432a]"}`}>{s.stock > 0 ? "in pharmacy" : "out of stock"}</span> : <span className="text-[#9aa3b5]">{s.source === "mine" ? "yours" : s.source === "clinic" ? "clinic" : ""}</span>}
                  </span>
                </button>
              </li>
            ))}
            <li className="px-3 py-1 text-[0.75em] text-[#9aa3b5]">Your earlier prescriptions, pharmacy stock, then common names · Enter to pick</li>
          </ul>
        )}
      </div>
    </div>
  );
}

function Investigations({ list, onChange }: { list: RxInvestigation[]; onChange: (l: RxInvestigation[]) => void }) {
  const tests = useTests();
  const sided = new Set(tests.filter((t) => t.sided).map((t) => t.id));
  const setAt = (i: number, patch: Partial<RxInvestigation>) => onChange(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div>
      <RxLabel>Investigations</RxLabel>
      <ul className="mt-[0.3em] space-y-[0.3em] text-[0.9em]">
        {list.map((t, i) => (
          <li key={i} className="group grid grid-cols-[0.8em_1fr_auto] items-center gap-x-[0.3em]">
            <span className="text-[#5b6478]">•</span>
            <span className="flex min-w-0 items-baseline gap-[0.3em]">
              <input className="rx-in min-w-0" value={t.name} onChange={(e) => setAt(i, { name: e.target.value, testId: undefined })} aria-label={`Investigation ${i + 1}`} />
              {t.side && <span className="shrink-0 font-semibold">({t.side})</span>}
            </span>
            <span className="no-print col-start-2 row-start-2 flex flex-wrap items-center gap-[0.4em]">
              {t.testId && sided.has(t.testId) && <SideChips value={t.side} onChange={(side) => setAt(i, { side })} />}
              <select
                className="rounded-md border-0 bg-[#eef1f8] py-[0.1em] pr-[1.4em] pl-[0.4em] text-[0.72em] font-semibold text-[#2b3f6c]"
                value={t.department ?? ""}
                onChange={(e) => setAt(i, { department: (e.target.value || null) as RxInvestigation["department"] })}
                aria-label="Where"
              >
                {TEST_DEPTS.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label}
                  </option>
                ))}
              </select>
            </span>
            <button type="button" tabIndex={-1} onClick={() => onChange(list.filter((_, j) => j !== i))} className="no-print col-start-3 row-start-1 text-[#9aa3b5] opacity-60 hover:text-[#c9432a] group-hover:opacity-100" aria-label={`Remove ${t.name}`}>
              <Trash size={13} />
            </button>
          </li>
        ))}
      </ul>
      <div className="no-print mt-[0.4em] text-[0.9em]">
        <TestSearch
          exclude={list.filter((t) => t.testId && !sided.has(t.testId)).map((t) => t.testId!)}
          onPick={(t) => onChange([...list, { name: t.name, department: t.department as RxInvestigation["department"], testId: t.id }])}
          onFree={(name) => onChange([...list, { name, department: guessDept(name) as RxInvestigation["department"] }])}
        />
      </div>
    </div>
  );
}

/** Add a saved set to the pad without duplicating what is already written. */
export function applyTemplate(x: RxData, t: RxData): RxData {
  return {
    ...x,
    diagnosis: x.diagnosis.trim() ? x.diagnosis : t.diagnosis,
    medicines: [...x.medicines, ...t.medicines.filter((m) => !x.medicines.some((y) => medKey(y.name) === medKey(m.name)))],
    investigations: [...x.investigations, ...t.investigations.filter((i) => !x.investigations.some((y) => y.name.toLowerCase() === i.name.toLowerCase()))],
    advice: x.advice.trim() ? x.advice : t.advice,
  };
}

/** The editable page body, laid out exactly like the printed one. */
function EditBody({ ed }: { ed: RxEditorState }) {
  const d = ed.data!;
  const [active, setActive] = useState<number | null>(null);
  const set = <K extends keyof RxData>(k: K) => (v: RxData[K]) => ed.update((x) => ({ ...x, [k]: v }));
  const today = istNow().date;
  const live = ed.loaded?.liveVitals ?? {};
  const vitalsDiffer = Object.keys(live).some((k) => live[k] !== d.vitals[k]);
  const previous = ed.loaded?.previous;
  const prevByKey = new Map((previous?.data.medicines ?? []).map((m) => [medKey(m.name), m]));
  const applySet = async (id: string) => {
    const r = await post<{ data: RxData }>(`/prescriptions/templates/${id}/use`);
    ed.update((x) => applyTemplate(x, r.data));
  };
  type TextKey = "complaints" | "history" | "medicationHistory" | "allergies" | "personalHistory" | "examination" | "diagnosis";
  const field = (label: string, k: TextKey, ph: string, alert = false) => (
    <div>
      <RxLabel>{label}</RxLabel>
      <SuggestText field={k} className={`mt-[0.2em] text-[0.9em] ${alert ? "font-semibold !text-[#c0262d]" : ""}`} placeholder={ph} value={d[k] ?? ""} onChange={(v) => set(k)(v)} onTemplate={k === "diagnosis" ? (id) => applySet(id) : undefined} aria-label={label} />
    </div>
  );
  // BMI follows weight and height as they are typed.
  const setVital = (k: string, v: string) => {
    const next = { ...d.vitals, [k]: v };
    if (k === "Wt" || k === "Ht") {
      const b = bmiOf(next);
      if (b) next.BMI = b;
      else delete next.BMI;
    }
    set("vitals")(next);
  };
  const bmi = d.vitals.BMI || bmiOf(d.vitals);
  const bookUrl = ed.doc && showBookQr(ed.doc) ? ed.doc.bookUrl : null;
  return (
    <div className="grid flex-1 grid-cols-[34%_1fr] gap-[5%] px-[6%] pt-[1.4em] pb-[1em]">
      <aside className="flex flex-col gap-[1em] border-r border-[#d9dde6] pr-[1.2em]">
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
                <input className="rx-in min-w-0 font-semibold" value={d.vitals[k] ?? ""} placeholder={k === "Ht" ? "cm" : k === "Wt" ? "kg" : undefined} onChange={(e) => setVital(k, e.target.value)} />
              </label>
            ))}
          </div>
          {/* BMI under the vitals, worked out from weight and height as they are typed. */}
          <p className="mt-[0.45em] flex items-baseline gap-[0.4em] border-t border-dotted border-[#c9d0de] pt-[0.35em] text-[0.85em] tabular-nums" title="From weight and height">
            <span className="shrink-0 text-[#5b6478]">BMI</span>
            {bmi ? (
              <>
                <b>{bmi}</b>
                <span className="text-[0.85em] text-[#9aa3b5]">kg/m²</span>
              </>
            ) : (
              <span className="text-[0.85em] font-normal text-[#9aa3b5]">fills in from Wt and Ht</span>
            )}
          </p>
        </div>
        {field("Examination", "examination", "SLR +ve at 40° (L)…")}
        <Investigations list={d.investigations} onChange={set("investigations")} />
        {bookUrl && <RxBookQr url={bookUrl} />}
      </aside>
      <section className="min-w-0">
        <div className="space-y-[0.8em] border-b border-[#d9dde6] pb-[1em]">
          {/* Diagnosis: only the triangle on the pad, never the word. */}
          <div className="flex items-start gap-[0.55em]">
            <RxTriangle />
            <div className="min-w-0 flex-1">
              <SuggestText field="diagnosis" className="text-[0.98em] font-semibold" placeholder="Diagnosis, e.g. PIVD L4-L5…" value={d.diagnosis ?? ""} onChange={(v) => set("diagnosis")(v)} onTemplate={(id) => applySet(id)} aria-label="Diagnosis" />
            </div>
          </div>
          {field("Chief complaints", "complaints", "Low back pain × 3 months…")}
          {field("Past history", "history", "DM, HTN, past surgery…")}
          {field("Medication history", "medicationHistory", "On antihypertensives, thyroxine…")}
          {field("Drug allergy", "allergies", "No known drug allergy / allergic to…", allergyIsAlert(d.allergies))}
          {field("Personal / family history", "personalHistory", "Non-smoker, family h/o DM…")}
        </div>
        <div className="mt-[1em]">
          <RxSymbol />
        </div>
        <ol className="mt-[0.6em] space-y-[0.5em]">
          {d.medicines.map((m, i) => (
            <MedicineRow
              key={i}
              m={m}
              i={i}
              before={previous ? prevByKey.get(medKey(m.name)) ?? null : false}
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
          <SuggestText field="advice" className="mt-[0.2em] text-[0.92em]" placeholder="Hot fomentation, avoid forward bending, physio for 10 days…" value={d.advice} onChange={(v) => set("advice")(v)} aria-label="Advice" />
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

/**
 * Earlier prescriptions beside the pad: pick a visit, add single medicines
 * with "+", repeat all, and see what was stopped since the last one.
 */
function HistoryPanel({ ed }: { ed: RxEditorState }) {
  const past = [...(ed.loaded?.sameVisit ?? []).map((r) => ({ ...r, label: `Today · ${r.doctorName}` })), ...(ed.loaded?.history ?? []).map((r) => ({ ...r, label: `${r.date ? new Date(`${r.date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit", timeZone: "UTC" }) : r.number} · ${r.doctorName ?? ""}` }))];
  const [sel, setSel] = useState(0);
  const [open, setOpen] = useState(true);
  if (!past.length || !ed.data) return null;
  const cur = past[Math.min(sel, past.length - 1)]!;
  const have = new Set(ed.data.medicines.map((m) => medKey(m.name)));
  const last = ed.loaded?.previous;
  const stopped = last ? last.data.medicines.filter((m) => !have.has(medKey(m.name))) : [];
  const add = (m: RxMedicine) => ed.update((d) => (d.medicines.some((x) => medKey(x.name) === medKey(m.name)) ? d : { ...d, medicines: [...d.medicines, { ...m }] }));
  return (
    <section className="no-print card mb-4 overflow-hidden">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between px-4 py-3 text-left">
        <span className="font-semibold">
          Earlier prescriptions <span className="font-normal text-muted">· {past.length}</span>
        </span>
        <span className="text-sm text-muted">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div className="border-t border-rule px-4 pt-3 pb-4">
          <div className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto px-1">
            {past.map((r, i) => (
              <button key={r.id} type="button" onClick={() => setSel(i)} className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold ${i === sel ? "bg-ink text-paper" : "bg-paper-2 text-ink-2 hover:bg-rule"}`}>
                {r.label}
              </button>
            ))}
          </div>
          <div className="mt-3 grid gap-4 md:grid-cols-[1fr_16rem]">
            <div>
              {cur.data.diagnosis && <p className="text-sm"><b>Diagnosis:</b> {cur.data.diagnosis}</p>}
              <ul className="mt-2 space-y-1 text-sm">
                {cur.data.medicines.map((m, i) => {
                  const on = have.has(medKey(m.name));
                  return (
                    <li key={i} className="flex items-center justify-between gap-2 rounded-xl bg-paper px-3 py-1.5">
                      <span className="min-w-0">
                        <b>{m.name}</b> <span className="text-muted">{[m.dose, m.timing, m.duration && `× ${m.duration}`].filter(Boolean).join(" · ")}</span>
                      </span>
                      <button type="button" disabled={on} onClick={() => add(m)} className={`grid size-7 shrink-0 place-items-center rounded-full text-sm font-bold ${on ? "text-sage" : "bg-ink text-paper hover:bg-ember"}`} aria-label={on ? `${m.name} already on the pad` : `Add ${m.name}`}>
                        {on ? "✓" : "+"}
                      </button>
                    </li>
                  );
                })}
                {cur.data.medicines.length === 0 && <li className="text-faint">No medicines</li>}
              </ul>
              {cur.data.advice && <p className="mt-2 text-sm text-muted">Advice: {cur.data.advice}</p>}
              {cur.data.medicines.some((m) => !have.has(medKey(m.name))) && (
                <button type="button" className="btn btn-ghost btn-sm mt-2" onClick={() => cur.data.medicines.forEach(add)}>
                  <Copy size={14} /> Add all medicines
                </button>
              )}
            </div>
            {stopped.length > 0 && (
              <div className="rounded-2xl bg-amber-soft p-3 text-sm text-amber">
                <p className="font-semibold">Not on today's pad (were on {last?.number})</p>
                <ul className="mt-1 space-y-1">
                  {stopped.map((m, i) => (
                    <li key={i} className="flex items-center justify-between gap-2">
                      <span>{m.name}</span>
                      <button type="button" className="text-xs font-semibold underline" onClick={() => add(m)}>
                        continue
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** Saved prescription sets: apply one, or save the current pad as a set. */
function SetsMenu({ ed, toast }: { ed: RxEditorState; toast: (t: string, tone?: "ok" | "error" | "info") => void }) {
  const dialog = useDialog();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ id: string; name: string; uses: number; data: RxData }[] | null>(null);
  const load = () => get<{ templates: { id: string; name: string; uses: number; data: RxData }[] }>("/prescriptions/templates").then((r) => setList(r.templates));
  return (
    <div className="relative">
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => (setOpen(!open), !open && load())} aria-expanded={open}>
        Sets
      </button>
      {open && (
        <div className="card absolute right-0 z-40 mt-2 w-80 p-2 shadow-xl">
          <p className="px-2 pt-1 pb-2 text-xs text-muted">A set fills medicines, tests and advice for a diagnosis. Typing the diagnosis also offers it.</p>
          <ul className="max-h-64 overflow-auto">
            {(list ?? []).map((t) => (
              <li key={t.id} className="flex items-center gap-1">
                <button
                  type="button"
                  className="flex-1 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-paper-2"
                  onClick={async () => {
                    const r = await post<{ data: RxData }>(`/prescriptions/templates/${t.id}/use`);
                    ed.update((x) => applyTemplate(x, r.data));
                    setOpen(false);
                    toast(`Added “${t.name}”`);
                  }}
                >
                  <b>{t.name}</b> <span className="text-xs text-muted">· {t.data.medicines.length} medicines</span>
                </button>
                <button
                  type="button"
                  className="rounded-lg px-2 py-1 text-xs text-faint hover:text-ember-deep"
                  onClick={async () => {
                    if (!(await dialog.confirm({ title: `Delete the set “${t.name}”?`, body: "Prescriptions already written are not changed.", confirm: "Delete set", danger: true }))) return;
                    await del(`/prescriptions/templates/${t.id}`);
                    load();
                  }}
                  aria-label={`Delete ${t.name}`}
                >
                  <Trash size={13} />
                </button>
              </li>
            ))}
            {list && list.length === 0 && <li className="px-2 py-1.5 text-sm text-faint">No sets yet</li>}
          </ul>
          <button
            type="button"
            className="btn btn-primary btn-sm mt-2 w-full"
            disabled={!ed.data || (!ed.data.medicines.length && !ed.data.advice.trim())}
            onClick={async () => {
              const name = await dialog.prompt({ title: "Save this pad as a set", label: "Name of the set (usually the diagnosis)", initial: ed.data?.diagnosis.split("\n")[0] ?? "", required: true, minLength: 2, confirm: "Save set" });
              if (!name) return;
              try {
                const r = await post<{ updated?: boolean }>("/prescriptions/templates", { name: name.trim(), data: ed.data });
                toast(r.updated ? "Set updated" : "Set saved");
                load();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              }
            }}
          >
            Save this pad as a set
          </button>
        </div>
      )}
    </div>
  );
}

const SAVE_TEXT = { idle: "", dirty: "Typing…", saving: "Saving…", saved: "Saved", error: "Not saved · retrying" } as const;

export function RxEditor({ ed, onSigned, toast }: { ed: RxEditorState; onSigned?: () => void; toast: (t: string, tone?: "ok" | "error" | "info") => void }) {
  const { sendWhatsApp: sendWa, waMode, setWaMode, printAtReception: print, setPrintAtReception: setPrint } = ed;
  const [busy, setBusy] = useState(false);
  const dialog = useDialog();
  const { user } = useAuth();
  if (ed.error) return <p className="card p-5 text-sm text-ember-deep">{ed.error}</p>;
  if (!ed.doc) return <div className="mx-auto aspect-[210/297] w-full max-w-[210mm] animate-pulse rounded bg-white/70" />;
  const prev = ed.loaded?.previous;
  // Another doctor (or the desk) may correct this prescription, but only its own doctor or the admin signs it.
  const rxDoctorId = (ed.loaded?.rx as { doctorId?: string } | undefined)?.doctorId;
  const canSign = !rxDoctorId || rxDoctorId === user?.id || user?.role === "admin";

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
          <span className={ed.save === "error" ? "font-semibold text-ember-deep" : "text-faint"} role={ed.save === "error" ? "alert" : undefined}>
            {SAVE_TEXT[ed.save]}
            {ed.save === "error" && ed.saveError ? ` (${ed.saveError})` : ""}
          </span>
          {ed.save === "error" && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => ed.flush().catch(() => {})}>
              Save now
            </button>
          )}
          {ed.long && <span className="chip bg-sky-soft text-sky">Long: prints on 2 pages</span>}
        </p>
        <div className="flex flex-wrap gap-2">
          {prev && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={async () => {
                if (ed.data!.medicines.length && !(await dialog.confirm({ title: "Replace the medicines?", body: `The medicines on the pad will be replaced with those of the last prescription${prev.number ? ` (${prev.number})` : ""}.`, confirm: "Replace" }))) return;
                ed.update((d) => ({ ...d, medicines: prev.data.medicines, advice: d.advice || prev.data.advice, diagnosis: d.diagnosis || prev.data.diagnosis }));
              }}
            >
              <Copy size={15} /> Repeat last Rx{prev.number ? ` (${prev.number})` : ""}
            </button>
          )}
          <SetsMenu ed={ed} toast={toast} />
          {ed.status === "final" && ed.rxId && (
            <a className="btn btn-ghost btn-sm" href={`/rx/${ed.rxId}?print=1`} target="_blank" rel="noreferrer">
              <Printer size={15} /> Print here
            </a>
          )}
        </div>
      </div>

      {ed.restore && (
        <div role="alert" className="no-print mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-amber-soft p-4 text-amber">
          <p className="flex-1 text-sm">
            <b>Unsaved changes on this device</b> from {new Date(ed.restore.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} did not reach the server.
          </p>
          <button type="button" className="btn btn-primary btn-sm" onClick={ed.restoreDraft}>
            Restore unsaved changes
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={ed.discardDraft}>
            Discard
          </button>
        </div>
      )}

      <HistoryPanel ed={ed} />

      <RxPaper doc={ed.doc} grow onLength={ed.setLong}>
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
        {!canSign ? (
          <p className="max-w-xs text-right text-sm text-muted">Changes are saved. {ed.doc.doctorName} signs this prescription (only its own doctor or the admin can sign).</p>
        ) : (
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
        )}
      </div>
    </div>
  );
}
