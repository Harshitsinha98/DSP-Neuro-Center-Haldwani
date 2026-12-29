/** Patient's copy of a signed prescription, opened from the WhatsApp link. */
import { RX_PRINT_CSS, RxPaper, type RxDoc } from "@dsp/ui";
import { useCallback, useEffect, useState } from "react";
import { friendlyError, publicRequest, type FriendlyError } from "../../lib/api";
import LinkError from "./LinkError";

type Lang = "hi" | "en";
const COPY = {
  hi: { loading: "पर्चा खुल रहा है…", notFound: "यह पर्चा नहीं मिला। WhatsApp वाला पूरा लिंक खोलें या क्लिनिक पर कॉल करें।", print: "प्रिंट / PDF सेव करें", tip: "फ़ोन पर: प्रिंट दबाएँ, फिर “Save as PDF” चुनें।", note: "यह डॉक्टर द्वारा डिजिटल रूप से साइन किया गया पर्चा है। दवा केमिस्ट को यही दिखा सकते हैं।" },
  en: { loading: "Opening your prescription…", notFound: "We couldn't find this prescription. Open the full link from WhatsApp, or call the clinic.", print: "Print / save as PDF", tip: "On a phone: tap Print, then choose “Save as PDF”.", note: "This prescription is digitally signed by the doctor. You can show it at any chemist." },
} as const;

export default function RxPatient({ lang }: { lang: Lang }) {
  const c = COPY[lang];
  const [rx, setRx] = useState<RxDoc | null>(null);
  const [others, setOthers] = useState<RxDoc[]>([]);
  const [error, setError] = useState<FriendlyError | "missing" | null>(null);
  const load = useCallback(() => {
    const p = new URLSearchParams(location.search);
    const id = p.get("id") ?? "";
    const t = p.get("t") ?? "";
    if (!id || !t) return setError("missing");
    setError(null);
    publicRequest<{ rx: RxDoc; others?: RxDoc[] }>(`/prescriptions/${encodeURIComponent(id)}?t=${encodeURIComponent(t)}`)
      .then((d) => {
        setRx(d.rx);
        setOthers(d.others ?? []);
        document.title = `${d.rx.number ?? "Prescription"} · ${d.rx.patient.name}`;
      })
      .catch((err) => setError(friendlyError(err, lang)));
  }, [lang]);
  useEffect(load, [load]);
  if (error) return <LinkError lang={lang} error={error} notFound={c.notFound} onRetry={load} />;
  if (!rx) return <p className="text-muted">{c.loading}</p>;
  return (
    <div>
      <style>{RX_PRINT_CSS}</style>
      <div className="no-print mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-xl text-sm text-ink-2">{c.note}</p>
        <div className="text-right">
          <button type="button" className="btn btn-primary !min-h-11" onClick={() => print()}>
            {c.print}
          </button>
          <p className="mt-1 text-xs text-faint">{c.tip}</p>
        </div>
      </div>
      {/* Every doctor seen at this visit; each prints on its own A4 page. */}
      <div className="rx-print -mx-2 space-y-8 sm:mx-0 print:space-y-0">
        {[...others, rx]
          .sort((a, b) => String(a.signedAt).localeCompare(String(b.signedAt)))
          .map((d, i) => (
            <div key={d.id} style={i ? { breakBefore: "page" } : undefined}>
              {others.length > 0 && <p className="no-print mb-2 text-sm font-semibold text-muted">{d.doctorName}</p>}
              <RxPaper doc={d} />
            </div>
          ))}
      </div>
    </div>
  );
}
