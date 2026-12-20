import { formatTime12, weekdayOf } from "./time";

const WEEKDAYS_HI = ["रविवार", "सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार"];
const WEEKDAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS_HI = ["जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर"];
const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export type Lang = "hi" | "en";

export function weekdayName(date: string, lang: Lang, short = false): string {
  const name = (lang === "hi" ? WEEKDAYS_HI : WEEKDAYS_EN)[weekdayOf(date)]!;
  if (!short) return name;
  return lang === "hi" ? name.replace("वार", "") : name.slice(0, 3);
}

export function monthName(month: number, lang: Lang, short = false): string {
  const name = (lang === "hi" ? MONTHS_HI : MONTHS_EN)[month - 1]!;
  return short && lang === "en" ? name.slice(0, 3) : name;
}

/** "2026-01-12" -> "सोमवार, 12 जनवरी" / "Monday, 12 January" */
export function formatDateLong(date: string, lang: Lang): string {
  const [, m, d] = date.split("-").map(Number);
  return `${weekdayName(date, lang)}, ${d} ${monthName(m!, lang)}`;
}

/** Same as formatTime12 but with Hindi day-part words for patient messages. */
export function formatTimeFor(time: string, lang: Lang): string {
  const t = formatTime12(time);
  if (lang === "en") return t;
  const h = Number(time.slice(0, 2));
  const part = h < 12 ? "सुबह" : h < 16 ? "दोपहर" : h < 19 ? "शाम" : "रात";
  return `${part} ${t.replace(/ (AM|PM)$/, "")}`;
}
