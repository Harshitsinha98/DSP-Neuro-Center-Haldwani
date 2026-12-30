/**
 * The clinic's test list (Lotus Diagnostic: lab, X-ray, CT, MRI, ultrasound,
 * NCV/EMG/EEG). Loaded once per session and searched on the device, so the
 * doctor sees matches as they type. Used on the prescription, by the
 * technician (to add a test) and at reception (to send for a test directly).
 */
import type { Department } from "@dsp/shared";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { get } from "../lib/api";

export type LabTest = {
  id: string;
  name: string;
  category: "blood" | "xray" | "ct" | "mri" | "usg" | "neuro";
  department: Department;
  rate: number | null;
  suggested: number | null;
  gstRate: number;
  sac: string;
  sided: boolean;
  main: boolean;
  addon: boolean;
  sortOrder: number;
  active: boolean;
};
export type Side = "Rt" | "Lt" | "Both";
export const SIDES: Side[] = ["Rt", "Lt", "Both"];

export const TEST_CATS: { key: LabTest["category"]; label: string }[] = [
  { key: "blood", label: "Blood / Lab" },
  { key: "xray", label: "X-ray" },
  { key: "ct", label: "CT" },
  { key: "mri", label: "MRI" },
  { key: "usg", label: "USG" },
  { key: "neuro", label: "NCV/EMG/EEG" },
];

let cache: Promise<LabTest[]> | null = null;
/** The active test list; `refresh` after the admin edits it. */
export function loadTests(refresh = false) {
  if (!cache || refresh) cache = get<{ tests: LabTest[] }>("/tests").then((r) => r.tests).catch((e) => ((cache = null), Promise.reject(e)));
  return cache;
}
export function useTests() {
  const [tests, setTests] = useState<LabTest[]>([]);
  useEffect(() => {
    loadTests().then(setTests).catch(() => {});
  }, []);
  return tests;
}

const norm = (s: string) => s.toLowerCase().replace(/-/g, "");
/** Words in any order; names starting with the text first, then main tests. */
export function searchTests(tests: LabTest[], q: string, category?: string | null, limit = 12) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  const nq = norm(q.trim());
  return tests
    .filter((t) => (!category || t.category === category) && words.every((w) => norm(t.name).includes(w)))
    // Name starts with the text, then main tests, then where the first word appears ("contrast" finds "MRI Contrast" before "… + Contrast").
    .sort((a, b) => Number(norm(b.name).startsWith(nq)) - Number(norm(a.name).startsWith(nq)) || Number(b.main) - Number(a.main) || (words[0] ? norm(a.name).indexOf(words[0]) - norm(b.name).indexOf(words[0]) : 0) || a.sortOrder - b.sortOrder)
    .slice(0, category && !words.length ? 200 : limit);
}

export const testLabel = (t: { name: string; side?: Side | null }) => (t.side ? `${t.name} (${t.side})` : t.name);

/** Small Rt / Lt / Both toggle for tests done on one side. */
export function SideChips({ value, onChange, className = "" }: { value?: Side | null; onChange: (s: Side | undefined) => void; className?: string }) {
  return (
    <span className={`inline-flex gap-1 ${className}`} role="group" aria-label="Side">
      {SIDES.map((s) => (
        <button
          key={s}
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange(value === s ? undefined : s)}
          aria-pressed={value === s}
          className={`rounded-full px-2 py-px text-[0.72em] font-bold ring-1 ${value === s ? "bg-[#2b3f6c] text-white ring-[#2b3f6c]" : value ? "bg-white text-[#2b3f6c] ring-[#c9d0de]" : "bg-[#fdf0d8] text-[#9a6a00] ring-[#e9c98a]"}`}
        >
          {s}
        </button>
      ))}
    </span>
  );
}

/**
 * Search box over the test list with category chips. A chip opens the whole
 * category to tick through. Enter adds the highlighted test; if nothing
 * matches, Enter adds what was typed as a free-text test (`onFree`).
 */
export function TestSearch({ onPick, onFree, exclude = [], placeholder = "+ Add test (type or pick a group)", className = "", inputClass = "", compact = false, onlyCategories }: { onPick: (t: LabTest) => void; onFree?: (name: string) => void; exclude?: string[]; placeholder?: string; className?: string; inputClass?: string; compact?: boolean; onlyCategories?: LabTest["category"][] }) {
  const tests = useTests();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [hi, setHi] = useState(0);
  const [focus, setFocus] = useState(false);
  const pool = useMemo(() => (onlyCategories ? tests.filter((t) => onlyCategories.includes(t.category)) : tests), [tests, onlyCategories]);
  const list = useMemo(() => (q.trim().length >= 2 || cat ? searchTests(pool, q, cat) : []), [pool, q, cat]);
  useEffect(() => setHi(0), [q, cat]);
  const open = (focus || !!cat) && list.length > 0;
  const pick = (t: LabTest) => {
    onPick(t);
    setQ("");
    // Keep a category open so several tests can be ticked one after another.
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(h + 1, list.length - 1)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
    else if (e.key === "Enter") {
      e.preventDefault();
      const t = list[hi];
      if (t && !exclude.includes(t.id)) pick(t);
      else if (q.trim() && onFree) (onFree(q.trim()), setQ(""));
    } else if (e.key === "Escape") (setCat(null), setQ(""));
  };
  const cats = TEST_CATS.filter((c) => !onlyCategories || onlyCategories.includes(c.key));
  return (
    <div className={`relative ${className}`}>
      <input
        className={inputClass || "rx-in rx-add"}
        placeholder={placeholder}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={onKey}
        onFocus={() => setFocus(true)}
        onBlur={() => setTimeout(() => setFocus(false), 150)}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-label="Add test"
      />
      {cats.length > 1 && (
        <div className={`mt-[0.35em] flex flex-wrap gap-[0.3em] ${compact ? "text-[0.9em]" : ""}`}>
          {cats.map((c) => (
            <button
              key={c.key}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setCat(cat === c.key ? null : c.key)}
              aria-pressed={cat === c.key}
              className={`rounded-full px-[0.6em] py-[0.1em] text-[0.72em] font-semibold ring-1 ${cat === c.key ? "bg-[#2b3f6c] text-white ring-[#2b3f6c]" : "bg-white text-[#2b3f6c] ring-[#c9d0de] hover:ring-[#2b3f6c]"}`}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
      {open && (
        <ul role="listbox" className="absolute inset-x-0 z-30 mt-1 max-h-72 overflow-auto rounded-xl bg-white p-1 text-[0.86em] text-[#1c1c1c] shadow-xl ring-1 ring-black/10">
          {cat && (
            <li className="flex items-center justify-between px-3 py-1 text-[0.8em] text-[#5b6478]">
              <span>{TEST_CATS.find((c) => c.key === cat)?.label} · tap to add</span>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setCat(null)} className="font-semibold text-[#2b3f6c] hover:underline">
                Close
              </button>
            </li>
          )}
          {list.map((t, i) => {
            const have = exclude.includes(t.id);
            return (
              <li key={t.id} role="option" aria-selected={i === hi}>
                <button type="button" disabled={have} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(t)} onMouseEnter={() => setHi(i)} className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left ${i === hi ? "bg-[#eef1f8]" : ""} ${have ? "opacity-50" : ""}`}>
                  <span className={t.main ? "font-semibold" : ""}>{t.name}</span>
                  <span className="shrink-0 text-[0.78em] text-[#5b6478]">
                    {have ? "added ✓" : [t.sided && "Rt/Lt", t.rate != null && `₹${t.rate}`].filter(Boolean).join(" · ")}
                  </span>
                </button>
              </li>
            );
          })}
          {q.trim() && onFree && !cat && (
            <li className="px-3 py-1 text-[0.75em] text-[#9aa3b5]">Not in the list? Press Enter to write “{q.trim()}” as it is</li>
          )}
        </ul>
      )}
      {focus && !cat && q.trim().length >= 2 && list.length === 0 && onFree && (
        <p className="absolute inset-x-0 z-30 mt-1 rounded-xl bg-white px-3 py-2 text-[0.78em] text-[#5b6478] shadow-xl ring-1 ring-black/10">Not in the test list. Press Enter to write it as it is.</p>
      )}
    </div>
  );
}
