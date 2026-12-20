/** Bookings made on this device, so patients can reopen their token without logging in. */
export type SavedBooking = { code: string; url: string; date: string; slot: string; token: string; serviceHi: string; serviceEn: string; savedAt: number };

const KEY = "dsp:bookings";

export function loadSaved(): SavedBooking[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as SavedBooking[];
    // Migrate the single-booking format used by the first release.
    const legacy = localStorage.getItem("dsp:last-booking");
    if (legacy) {
      const l = JSON.parse(legacy);
      if (l?.code && !raw.some((b) => b.code === l.code)) raw.push({ code: l.code, url: l.url, date: l.date, slot: "", token: "", serviceHi: "", serviceEn: "", savedAt: Date.now() });
      localStorage.removeItem("dsp:last-booking");
      localStorage.setItem(KEY, JSON.stringify(raw));
    }
    return raw;
  } catch {
    return [];
  }
}

export function saveBooking(b: Omit<SavedBooking, "savedAt">) {
  try {
    const list = loadSaved().filter((x) => x.code !== b.code);
    list.unshift({ ...b, savedAt: Date.now() });
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 20)));
  } catch {}
}

export function forgetBooking(code: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify(loadSaved().filter((x) => x.code !== code)));
  } catch {}
}

/** Relative link to the manage page in the visitor's language. */
export function localManageHref(url: string, lang: "hi" | "en") {
  const path = url.replace(/^https?:\/\/[^/]+/, "");
  return lang === "en" ? `/en${path}` : path;
}

/** Calendar file so the visit shows up in the phone's calendar with a reminder. */
export function icsFor(b: { code: string; date: string; slotStart: string; slotEnd: string; service: string; token: string; url: string }) {
  const toUtc = (date: string, time: string) => {
    const d = new Date(`${date}T${time}:00+05:30`);
    return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  };
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//DSP Neuro Center//Booking//EN",
    "BEGIN:VEVENT",
    `UID:${b.code}@dspneurocenter.in`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`,
    `DTSTART:${toUtc(b.date, b.slotStart)}`,
    `DTEND:${toUtc(b.date, b.slotEnd)}`,
    `SUMMARY:${b.service} · Token ${b.token}`,
    "LOCATION:DSP Neuro Center\\, New I.T.I. Road\\, Haldwani",
    `DESCRIPTION:Booking ID ${b.code}. Manage: ${b.url}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT2H",
    "ACTION:DISPLAY",
    "DESCRIPTION:DSP Neuro Center",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/calendar" }));
}
