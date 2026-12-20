import { formatTimeFor, istNow, toMinutes, weekdayName, type WeeklySchedule } from "@dsp/shared";
import { useEffect, useState } from "react";
import { getConfig } from "../../lib/api";

const ORDER = [1, 2, 3, 4, 5, 6, 0];
// 2026-01-04 is a Sunday; used only to look up weekday names.
const dateFor = (wd: number) => `2026-01-${String(4 + wd).padStart(2, "0")}`;

/** Weekly OPD hours with today highlighted and an open/closed badge. Staff edit these in the portal. */
export default function LiveHours({ lang, initial }: { lang: "hi" | "en"; initial: WeeklySchedule }) {
  const [schedule, setSchedule] = useState<WeeklySchedule>(initial);
  const [closedToday, setClosedToday] = useState<string | null>(null);
  const [now, setNow] = useState(() => istNow());

  useEffect(() => {
    getConfig()
      .then((c) => {
        setSchedule(c.schedule);
        setClosedToday(c.closures.find((x) => x.date === istNow().date)?.reason ?? null);
      })
      .catch(() => {});
    const id = setInterval(() => setNow(istNow()), 60_000);
    return () => clearInterval(id);
  }, []);

  const todays = schedule[now.weekday] ?? [];
  const openNow = !closedToday && todays.some((s) => now.minutes >= toMinutes(s.start) && now.minutes < toMinutes(s.end));
  const closedLabel = lang === "hi" ? "बंद" : "Closed";

  return (
    <div>
      <p className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-semibold ${openNow ? "bg-sage-soft text-sage" : "bg-paper-2 text-muted"}`}>
        <span className={openNow ? "live-dot" : "size-2 rounded-full bg-faint"} aria-hidden="true" />
        {closedToday
          ? `${lang === "hi" ? "आज बंद" : "Closed today"}: ${closedToday}`
          : openNow
            ? lang === "hi" ? "अभी OPD चालू है" : "OPD open now"
            : lang === "hi" ? "अभी OPD बंद है" : "OPD closed now"}
      </p>
      <table className="mt-6 w-full text-left">
        <caption className="sr-only">{lang === "hi" ? "OPD का समय" : "OPD hours"}</caption>
        <tbody>
          {ORDER.map((wd) => {
            const sessions = schedule[wd] ?? [];
            const isToday = wd === now.weekday;
            return (
              <tr key={wd} className={`border-b border-rule last:border-0 ${isToday ? "text-ink" : "text-ink-2"}`}>
                <th scope="row" className={`py-3 pr-4 font-medium ${isToday ? "font-semibold" : ""}`}>
                  {weekdayName(dateFor(wd), lang)}
                  {isToday && <span className="ml-2 rounded-full bg-ink px-2 py-0.5 text-[0.7rem] font-semibold text-paper align-middle">{lang === "hi" ? "आज" : "Today"}</span>}
                </th>
                <td className="num py-3 text-right text-muted">
                  {sessions.length === 0
                    ? closedLabel
                    : sessions.map((s) => `${formatTimeFor(s.start, lang)} – ${formatTimeFor(s.end, lang)}`).join("  ·  ")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
