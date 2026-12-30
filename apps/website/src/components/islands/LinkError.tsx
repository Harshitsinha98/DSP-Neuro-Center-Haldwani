/**
 * What the patient sees when a WhatsApp document link (prescription, pharmacy
 * bill, Lotus bill) does not open. The API answers 410 once a share link is
 * older than 180 days; 404 keeps each page's own "not found" text; anything
 * else (no internet, slow network, server trouble) gets a retry button.
 */
import { CLINIC, prettyPhone, tel } from "../../data/content";
import type { FriendlyError } from "../../lib/api";
import ErrorNote from "./ErrorNote";

type Lang = "hi" | "en";
const COPY = {
  hi: {
    expired: "यह लिंक पुराना हो गया है (180 दिन)। My bookings में मोबाइल नंबर से खोलें।",
    open: "My bookings खोलें",
    orCall: "या क्लिनिक पर कॉल करें, रिसेप्शन नया लिंक भेज देगा:",
  },
  en: {
    expired: "This link has expired (180 days). Open it from My bookings with your mobile number.",
    open: "Open My bookings",
    orCall: "Or call the clinic and reception will send a new link:",
  },
} as const;

export default function LinkError({ lang, error, notFound, onRetry }: { lang: Lang; error: FriendlyError | "missing"; notFound: string; onRetry: () => void }) {
  const c = COPY[lang];
  if (error !== "missing" && error.kind === "expired") {
    return (
      <div className="rounded-2xl bg-card p-6 ring-1 ring-rule" role="alert">
        <p className="text-lg font-medium text-ink">{c.expired}</p>
        <a href={lang === "hi" ? "/my-bookings" : "/en/my-bookings"} className="btn btn-primary mt-5 !min-h-12">
          {c.open}
        </a>
        <p className="mt-5 text-sm text-muted">
          {c.orCall}{" "}
          <a href={tel(CLINIC.appointmentPhone)} className="num font-semibold text-ink underline underline-offset-4">
            {prettyPhone(CLINIC.appointmentPhone)}
          </a>
        </p>
      </div>
    );
  }
  if (error === "missing" || error.kind === "not_found" || error.kind === "validation") {
    return <p className="rounded-2xl bg-card p-6 text-ink-2 ring-1 ring-rule">{notFound}</p>;
  }
  return <ErrorNote lang={lang} error={error} onRetry={onRetry} showCall />;
}
