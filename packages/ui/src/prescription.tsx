/**
 * The clinic's prescription pad, drawn like the printed DSP Neuro Center
 * letterhead. Used on the doctor's screen (with an editable body), for
 * printing at reception, by departments and on the patient's WhatsApp link.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BrandQr } from "./brandqr";

export type RxMedicine = { name: string; dose: string; timing: string; duration: string; instructions: string; itemId?: string };
export type RxSide = "Rt" | "Lt" | "Both";
export type RxInvestigation = { name: string; department: string | null; testId?: string; side?: RxSide };
export type RxData = {
  complaints: string;
  history: string;
  /** Older prescriptions don't have these three. */
  medicationHistory?: string;
  allergies?: string;
  personalHistory?: string;
  examination: string;
  vitals: Record<string, string>;
  diagnosis: string;
  medicines: RxMedicine[];
  investigations: RxInvestigation[];
  advice: string;
  followupDate: string | null;
  pharmacy: boolean;
};
export type RxPad = {
  doctorNameEn: string;
  doctorNameHi: string;
  degreesEn: string;
  degreesHi: string;
  titleEn: string;
  titleHi: string;
  regNo: string;
  linesEn: string[];
  linesHi: string[];
  timingEn: string;
  closedHi: string;
  footerNote: string;
  /** Print the "scan to book" QR on the pad. On unless set to false. */
  bookingQr?: boolean;
};
export type RxDoc = {
  id: string;
  number: string | null;
  status: string;
  version: number;
  signedAt: string | null;
  editedByName?: string | null;
  editedAt?: string | null;
  data: RxData;
  pad: RxPad;
  clinic: { nameEn: string; nameHi: string; addressEn: string; appointmentPhone: string; doctorPhone?: string };
  doctorName: string;
  patient: { name: string; uid: string; age: number | null; gender: string | null; phone?: string };
  visit: { date: string; token: string; service: string };
  /** Where the booking QR on the pad leads (the website's booking page). */
  bookUrl?: string | null;
};

export const NAVY = "#2b3f6c";
const HINDI = { fontFamily: '"Tiro Devanagari Hindi", "Mukta", serif' };
const SERIF = { fontFamily: '"Fraunces Variable", Georgia, serif' };

const phone = (n?: string) => (n ? `+91 ${n.replace(/^91/, "")}` : "");
const fmtDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const fmtStamp = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

/** "1-0-1" → "सुबह 1 · रात 1" so patients read the dose easily. */
export function doseHi(dose: string) {
  const m = /^\s*(\d+(?:\.\d+)?|½)\s*-\s*(\d+(?:\.\d+)?|½)\s*-\s*(\d+(?:\.\d+)?|½)\s*$/.exec(dose);
  if (!m) return "";
  const parts = [
    ["सुबह", m[1]],
    ["दोपहर", m[2]],
    ["रात", m[3]],
  ].filter(([, n]) => n !== "0");
  return parts.map(([w, n]) => `${w} ${n}`).join(" · ");
}

export function RxLogo({ size = 76 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="46" fill="#fff" stroke="#1c1c1c" strokeWidth="2.5" />
      <path d="M50 20v62" stroke="#1c1c1c" strokeWidth="3" strokeLinecap="round" />
      <path d="M50 30c-9-8-22-9-32-4 8 1 15 4 20 9 4-2 8-3 12-5zM50 30c9-8 22-9 32-4-8 1-15 4-20 9-4-2-8-3-12-5z" fill="#1c1c1c" />
      <circle cx="50" cy="22" r="4" fill="#1c1c1c" />
      <path d="M61 44c-3-5-17-5-18 2-1 8 18 6 17 15-1 8-16 8-19 2" fill="none" stroke="#c9432a" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

export function RxLetterhead({ doc }: { doc: Pick<RxDoc, "pad" | "clinic"> }) {
  const p = doc.pad;
  return (
    <header className="relative px-[6%] pt-[4.5%]" style={{ color: NAVY }}>
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[60%] bg-gradient-to-b from-[#fbeee3] to-transparent" />
      <h1 className="relative text-center text-[2.15em] leading-none font-semibold tracking-tight" style={SERIF}>
        {doc.clinic.nameEn}
      </h1>
      <p className="relative mt-[0.45em] text-center text-[0.82em] font-semibold text-[#1c1c1c]">{doc.clinic.addressEn}</p>
      <div className="relative mt-[0.9em] grid grid-cols-[1fr_auto_1fr] items-start gap-[1.2em]">
        <div className="text-[0.86em] leading-snug" style={HINDI}>
          <p className="text-[1.25em]" style={{ color: NAVY }}>
            {p.doctorNameHi}
          </p>
          <p className="text-[#1c1c1c]">{p.degreesHi}</p>
          <p className="text-[#1c1c1c]">{p.titleHi}</p>
          <p className="text-[#1c1c1c]">रजि० सं० : {p.regNo.replace(/\D+/g, "")}</p>
          {p.linesHi.map((l) => (
            <p key={l} className="text-[#1c1c1c]">
              {l}
            </p>
          ))}
        </div>
        <div className="flex flex-col items-center">
          <RxLogo size={72} />
          <p className="mt-[0.3em] text-[0.68em] text-[#c9432a]" style={HINDI}>
            फोन से नम्बर लगाने हेतु
          </p>
          <p className="text-[0.82em] font-semibold text-[#c9432a] tabular-nums">{phone(doc.clinic.appointmentPhone)}</p>
        </div>
        <div className="text-right text-[0.8em] leading-snug">
          <p className="text-[1.25em]" style={{ color: NAVY }}>
            {p.doctorNameEn}
          </p>
          <p className="font-semibold text-[#1c1c1c]">{p.degreesEn}</p>
          <p className="font-semibold text-[#1c1c1c]">{p.titleEn}</p>
          <p className="font-semibold text-[#1c1c1c]">{p.regNo}</p>
          {p.linesEn.map((l) => (
            <p key={l} className="font-semibold text-[#1c1c1c]">
              {l}
            </p>
          ))}
          {doc.clinic.doctorPhone && <p className="font-semibold text-[#1c1c1c] tabular-nums">Mob.: {phone(doc.clinic.doctorPhone)}</p>}
        </div>
      </div>
      <div className="relative mt-[0.9em] h-[2px] bg-[#1c1c1c]" />
    </header>
  );
}

export function RxPatientLine({ doc }: { doc: Pick<RxDoc, "patient" | "visit" | "number"> }) {
  const p = doc.patient;
  const cell = "flex items-baseline gap-[0.4em] border-b border-dotted border-[#9aa3b5] pb-[0.15em]";
  return (
    <div className="grid grid-cols-[2.2fr_1fr_1.2fr] gap-x-[1.4em] gap-y-[0.55em] px-[6%] pt-[1em] text-[0.88em] text-[#1c1c1c]">
      <p className={cell}>
        <span className="shrink-0 text-[0.85em] text-[#5b6478]">Name</span>
        <span className="truncate font-semibold">{p.name}</span>
      </p>
      <p className={cell}>
        <span className="shrink-0 text-[0.85em] text-[#5b6478]">Age/Sex</span>
        <span className="font-semibold">{[p.age ? `${p.age} y` : null, p.gender?.[0]?.toUpperCase()].filter(Boolean).join(" / ") || "—"}</span>
      </p>
      <p className={cell}>
        <span className="shrink-0 text-[0.85em] text-[#5b6478]">Date</span>
        <span className="font-semibold tabular-nums">{fmtDate(doc.visit.date)}</span>
      </p>
      <p className={cell}>
        <span className="shrink-0 text-[0.85em] text-[#5b6478]">Patient ID</span>
        <span className="font-semibold tabular-nums">{p.uid}</span>
      </p>
      <p className={cell}>
        <span className="shrink-0 text-[0.85em] text-[#5b6478]">Token</span>
        <span className="font-semibold tabular-nums">{doc.visit.token}</span>
      </p>
      <p className={cell}>
        <span className="shrink-0 text-[0.85em] text-[#5b6478]">Rx No.</span>
        <span className="font-semibold tabular-nums">{doc.number ?? "draft"}</span>
      </p>
    </div>
  );
}

/** Small heading used in the left column of the pad. */
export function RxLabel({ children }: { children: ReactNode }) {
  return <p className="text-[0.72em] font-bold tracking-[0.08em] uppercase" style={{ color: NAVY }}>{children}</p>;
}

/**
 * The doctor's shorthand for "diagnosis": a small triangle (Δ). The pad shows only
 * the triangle, never the word; screen readers still hear "Diagnosis".
 */
export function RxTriangle({ title = "Diagnosis" }: { title?: string }) {
  return (
    <svg viewBox="0 0 20 18" width="1.25em" height="1.1em" role="img" aria-label={title} className="mt-[0.18em] shrink-0" style={{ color: NAVY }}>
      <title>{title}</title>
      <path d="M10 2.2 18 16H2Z" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * "Scan to book" QR at the foot of the left column, in the space that is usually empty
 * beside the medicines. It sits at the bottom of the column, so it adds no height to the page.
 */
export function RxBookQr({ url }: { url: string }) {
  return (
    <div className="rx-bookqr mt-auto flex items-center gap-[0.7em] border-t border-dotted border-[#c9d0de] pt-[0.9em]">
      <BrandQr value={url} title="Scan to book an appointment" className="aspect-square w-[6.4em] shrink-0 rounded-[0.4em] ring-1 ring-[#d9dde6]" />
      <p className="min-w-0 leading-tight">
        <span className="block text-[0.95em] font-semibold" style={{ ...HINDI, color: NAVY }}>
          स्कैन करें
        </span>
        <span className="block text-[0.8em]" style={{ ...HINDI, color: "#1c1c1c" }}>
          अपॉइंटमेंट बुक करें
        </span>
        <span className="mt-[0.25em] block text-[0.66em] text-[#5b6478]">Scan to book your next visit</span>
      </p>
    </div>
  );
}

export function RxSymbol() {
  return (
    <span className="text-[2.6em] leading-none font-semibold" style={{ ...SERIF, color: NAVY }} aria-label="Rx">
      ℞
    </span>
  );
}

const Block = ({ label, text, alert }: { label: string; text?: string; alert?: boolean }) =>
  text?.trim() ? (
    <div>
      <RxLabel>{label}</RxLabel>
      <p className={`mt-[0.2em] text-[0.9em] whitespace-pre-wrap ${alert ? "font-semibold text-[#c0262d]" : ""}`}>{text}</p>
    </div>
  ) : null;

/** "X-ray Knee AP/Lat" + "Rt" → "X-ray Knee AP/Lat (Rt)" */
export const investigationLabel = (t: RxInvestigation) => (t.side ? `${t.name} (${t.side})` : t.name);

/** Height and weight → BMI with one decimal, or "" if either is missing. */
export function bmiOf(vitals: Record<string, string>) {
  const wt = parseFloat(vitals.Wt ?? "");
  const ht = parseFloat(vitals.Ht ?? "");
  if (!(wt > 0) || !(ht > 30)) return "";
  return (wt / (ht / 100) ** 2).toFixed(1);
}

/** "No known drug allergy" and friends aren't an alert. */
export const allergyIsAlert = (a?: string) => !!a?.trim() && !/^\s*(no|nil|none|nkda)\b/i.test(a);

/**
 * Read-only body. Left: vitals, examination, tests.
 * Right: diagnosis (a triangle, no label) on top, then complaints and history, a line, then ℞ and the medicines.
 */
export function RxReadBody({ data, bookUrl }: { data: RxData; bookUrl?: string | null }) {
  const vitals = { ...(data.vitals ?? {}) };
  if (!vitals.BMI && bmiOf(vitals)) vitals.BMI = bmiOf(vitals);
  const bmi = vitals.BMI;
  // BMI gets its own line under the vitals instead of sitting in the grid.
  const vit = Object.entries(vitals).filter(([k, v]) => v && k !== "BMI");
  const hasHistory = [data.diagnosis, data.complaints, data.history, data.medicationHistory, data.allergies, data.personalHistory].some((x) => x?.trim());
  return (
    <div className="grid flex-1 grid-cols-[34%_1fr] gap-[5%] px-[6%] pt-[1.4em] pb-[1em] text-[#1c1c1c]">
      <aside className="flex flex-col gap-[1em] border-r border-[#d9dde6] pr-[1.2em]">
        {(vit.length > 0 || bmi) && (
          <div>
            <RxLabel>Vitals</RxLabel>
            <dl className="mt-[0.3em] grid grid-cols-2 gap-x-[0.6em] gap-y-[0.15em] text-[0.85em] tabular-nums">
              {vit.map(([k, v]) => (
                <div key={k} className="flex gap-[0.3em]">
                  <dt className="text-[#5b6478]">{k}</dt>
                  <dd className="font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
            {bmi && (
              <p className="mt-[0.45em] flex items-baseline gap-[0.4em] border-t border-dotted border-[#c9d0de] pt-[0.35em] text-[0.85em] tabular-nums">
                <span className="text-[#5b6478]">BMI</span>
                <b>{bmi}</b>
                <span className="text-[0.85em] text-[#9aa3b5]">kg/m²</span>
              </p>
            )}
          </div>
        )}
        <Block label="Examination" text={data.examination} />
        {data.investigations.length > 0 && (
          <div>
            <RxLabel>Investigations</RxLabel>
            <ul className="mt-[0.2em] list-disc space-y-[0.1em] pl-[1.1em] text-[0.9em]">
              {data.investigations.map((t, i) => (
                <li key={i}>{investigationLabel(t)}</li>
              ))}
            </ul>
          </div>
        )}
        {bookUrl && <RxBookQr url={bookUrl} />}
      </aside>
      <div>
        {hasHistory && (
          <div className="mb-[1em] space-y-[0.8em] border-b border-[#d9dde6] pb-[1em]">
            {data.diagnosis?.trim() && (
              <div className="flex items-start gap-[0.55em]">
                <RxTriangle />
                <p className="min-w-0 text-[0.98em] font-semibold whitespace-pre-wrap">{data.diagnosis}</p>
              </div>
            )}
            <Block label="Chief complaints" text={data.complaints} />
            <Block label="Past history" text={data.history} />
            <Block label="Medication history" text={data.medicationHistory} />
            <Block label="Drug allergy" text={data.allergies} alert={allergyIsAlert(data.allergies)} />
            <Block label="Personal / family history" text={data.personalHistory} />
          </div>
        )}
      <section>
        <RxSymbol />
        <ol className="mt-[0.6em] space-y-[0.8em]">
          {data.medicines.map((m, i) => (
            <li key={i} className="grid grid-cols-[1.6em_1fr] text-[0.98em]">
              <span className="tabular-nums text-[#5b6478]">{i + 1}.</span>
              <span>
                <span className="block font-semibold">{m.name}</span>
                <span className="block text-[0.9em]">
                  {[m.dose, m.timing, m.duration && `× ${m.duration}`].filter(Boolean).join("   ·   ")}
                </span>
                {(doseHi(m.dose) || m.instructions) && (
                  <span className="block text-[0.85em] text-[#5b6478]" style={HINDI}>
                    {[doseHi(m.dose), m.instructions].filter(Boolean).join(" · ")}
                  </span>
                )}
              </span>
            </li>
          ))}
          {data.medicines.length === 0 && <li className="text-[0.9em] text-[#9aa3b5]">—</li>}
        </ol>
        {data.advice.trim() && (
          <div className="mt-[1.4em]">
            <RxLabel>Advice</RxLabel>
            <p className="mt-[0.2em] text-[0.92em] whitespace-pre-wrap">{data.advice}</p>
          </div>
        )}
        {data.followupDate && (
          <p className="mt-[1.2em] inline-block rounded-[0.4em] border border-[#2b3f6c] px-[0.7em] py-[0.25em] text-[0.88em] font-semibold" style={{ color: NAVY }}>
            Follow-up on {fmtDate(data.followupDate)}
          </p>
        )}
      </section>
      </div>
    </div>
  );
}

export function RxSignature({ doc }: { doc: Pick<RxDoc, "doctorName" | "pad" | "signedAt" | "number" | "status" | "editedByName" | "editedAt"> }) {
  return (
    <div className="flex items-end justify-between px-[6%] pb-[1em] text-[0.78em] text-[#5b6478]">
      <p className="max-w-[55%]">
        {doc.status === "final" && doc.signedAt ? `Digitally signed on ${fmtStamp(doc.signedAt)}` : "Not signed yet"}
        {doc.editedByName && doc.editedAt && <span className="block">Amended by {doc.editedByName} on {fmtStamp(doc.editedAt)}</span>}
      </p>
      <div className="text-right">
        <p className="text-[1.5em] leading-none text-[#1c1c1c] italic" style={SERIF}>
          {doc.pad.doctorNameEn || doc.doctorName}
        </p>
        <div className="mt-[0.3em] ml-auto h-px w-[12em] bg-[#1c1c1c]" />
        <p className="mt-[0.2em]">
          {doc.pad.degreesEn} · {doc.pad.regNo}
        </p>
      </div>
    </div>
  );
}

export function RxFooter({ doc }: { doc: Pick<RxDoc, "pad"> }) {
  return (
    <footer className="relative mt-auto overflow-hidden text-[#3a2a1f]">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 800 120" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 40 C 200 0, 420 70, 800 10 L 800 120 L 0 120 Z" fill="#f4c7a3" />
        <path d="M0 52 C 220 18, 440 82, 800 26 L 800 120 L 0 120 Z" fill="#f0b78e" opacity="0.55" />
      </svg>
      <div className="relative grid grid-cols-[1fr_1.4fr_1fr] items-end gap-[1em] px-[6%] pt-[2.6em] pb-[1em] text-[0.72em]">
        <div>
          <p className="font-semibold">Timing :-</p>
          {doc.pad.timingEn.split("·").map((t) => (
            <p key={t} className="tabular-nums">
              {t.trim()}
            </p>
          ))}
        </div>
        <ul className="space-y-[0.1em]" style={HINDI}>
          <li>• कृपया दोपहिया वाहन चलाते समय हेलमेट अवश्य पहनें।</li>
          <li>• यातायात के नियमों का पालन करें।</li>
          <li>• कृपया अपने शहर को स्वच्छ रखें।</li>
        </ul>
        <div className="text-right">
          <p>{doc.pad.footerNote}</p>
          <p className="text-[1.5em] text-[#b5360f]" style={HINDI}>
            {doc.pad.closedHi}
          </p>
        </div>
      </div>
    </footer>
  );
}

/**
 * A4 sheet. `children` replaces the body (the doctor's editor); otherwise
 * the read-only body is drawn. Type scales with the sheet width so the page
 * looks the same on a phone, the doctor's screen and paper. On screen the
 * sheet is at least A4-tall and grows if there is more to show.
 *
 * Printing: a prescription that fits gives exactly one A4 page, as before.
 * A longer one (class `rx-long`) flows onto further pages instead of being
 * cut off: letterhead on page 1, signature and footer at the end, no medicine
 * split across two pages. `onLength` tells the editor when that happens.
 */
/** The booking QR is on unless the pad setting turns it off. */
export const showBookQr = (doc: Pick<RxDoc, "pad" | "bookUrl">) => Boolean(doc.bookUrl) && doc.pad.bookingQr !== false;

export function RxPaper({ doc, children, className = "", onLength }: { doc: RxDoc; children?: ReactNode; className?: string; grow?: boolean; onLength?: (long: boolean) => void }) {
  const ref = useRef<HTMLElement>(null);
  const [w, setW] = useState(794);
  const [long, setLong] = useState(false);
  const report = useRef(onLength);
  report.current = onLength;
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      if (!e) return;
      const width = e.contentRect.width;
      setW(width);
      // Height on paper: everything is sized in em, and print uses 15px at 210 mm (794px) wide,
      // so scale by the font size. Taller than A4 (1123px) = more than one page.
      const font = Math.max(9, (width / 794) * 15);
      const isLong = width > 0 && (el.offsetHeight * 15) / font > 1123 + 6;
      setLong((was) => {
        if (was !== isLong) report.current?.(isLong);
        return isLong;
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const size = Math.max(9, (w / 794) * 15);
  return (
    <article
      ref={ref}
      className={`rx-paper relative mx-auto flex w-full max-w-[210mm] flex-col bg-white text-left text-[#1c1c1c] shadow-[0_30px_80px_-40px_rgba(0,0,0,0.55),0_0_0_1px_rgba(0,0,0,0.06)] ${long ? "rx-long" : ""} ${className}`}
      style={{ fontSize: size, minHeight: w * 1.414 }}
    >
      {/* Later pages get a top margin; page 1 keeps the letterhead at the top edge. */}
      {long && <style>{RX_LONG_PAGE_CSS}</style>}
      {doc.status !== "final" && !children && (
        <span className="pointer-events-none absolute top-[42%] left-1/2 z-10 -translate-x-1/2 -rotate-[18deg] rounded-[0.3em] border-[3px] border-[#c9432a]/35 px-[0.6em] text-[3.4em] font-bold tracking-widest text-[#c9432a]/25 select-none print:hidden">
          DRAFT
        </span>
      )}
      <RxLetterhead doc={doc} />
      <RxPatientLine doc={doc} />
      {children ?? <RxReadBody data={doc.data} bookUrl={showBookQr(doc) ? doc.bookUrl : null} />}
      <div className="rx-end mt-auto">
        <RxSignature doc={doc} />
        <RxFooter doc={doc} />
      </div>
    </article>
  );
}

// Global page margins while a long prescription is on the page. A one-page sheet printed
// alongside it (the patient link can show several) is shortened to fit inside those margins.
const RX_LONG_PAGE_CSS = `@page { size: A4; margin: 12mm 0 10mm } @page :first { margin-top: 0 } @media print { .rx-paper:not(.rx-long) { height: 275mm !important } }`;

/**
 * Print rules: one A4 page with no browser margins and no shadows; a long
 * prescription (.rx-long) flows onto more pages without cutting anything.
 */
export const RX_PRINT_CSS = `
@page { size: A4; margin: 0 }
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden; }
  .rx-print, .rx-print * { visibility: visible; }
  .rx-print { position: absolute; left: 0; top: 0; width: 210mm; }
  .rx-paper { box-shadow: none !important; max-width: none !important; width: 210mm !important; height: 297mm !important; min-height: 0 !important; aspect-ratio: auto !important; font-size: 15px !important; overflow: hidden !important; }
  .rx-paper { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .rx-paper.rx-long { height: auto !important; overflow: visible !important; display: block !important; }
  .rx-paper.rx-long li, .rx-paper.rx-long .rx-end { break-inside: avoid; page-break-inside: avoid; }
  .rx-paper.rx-long .rx-end { margin-top: 1.5em; }
  .no-print { display: none !important; }
}`;
