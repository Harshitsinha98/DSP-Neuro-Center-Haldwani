/**
 * Friendly error box used by every island. Shows the plain message, a retry
 * button when trying again can help, and the server's own text in small print
 * so a patient can read it out to reception on the phone.
 */
import { CLINIC, prettyPhone, tel } from "../../data/content";
import type { FriendlyError } from "../../lib/api";

type Lang = "hi" | "en";
const COPY = {
  hi: { retry: "दोबारा कोशिश करें", call: "क्लिनिक पर कॉल करें", detail: "क्लिनिक को बताने के लिए" },
  en: { retry: "Try again", call: "Call the clinic", detail: "For the clinic" },
} as const;

export default function ErrorNote({
  error,
  lang,
  onRetry,
  retrying = false,
  dark = false,
  showCall,
  className = "",
}: {
  error: FriendlyError;
  lang: Lang;
  onRetry?: () => void;
  retrying?: boolean;
  dark?: boolean;
  /** Show the clinic phone. Defaults to on for server trouble and rate limits. */
  showCall?: boolean;
  className?: string;
}) {
  const c = COPY[lang];
  const call = showCall ?? (error.kind === "server" || error.kind === "rate_limit" || error.kind === "conflict");
  return (
    <div role="alert" className={`rounded-xl px-4 py-3 text-sm ${dark ? "bg-ember/20 text-paper" : "bg-ember-soft text-ember-deep"} ${className}`}>
      <p className="font-medium">{error.message}</p>
      {(onRetry && error.retry) || call ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {onRetry && error.retry && (
            <button type="button" className="btn btn-primary !min-h-10 text-sm" onClick={onRetry} disabled={retrying} aria-busy={retrying}>
              {c.retry}
            </button>
          )}
          {call && (
            <a href={tel(CLINIC.appointmentPhone)} className={`btn !min-h-10 text-sm ${dark ? "text-paper ring-1 ring-white/30" : "btn-ghost"}`}>
              {c.call} <span className="num">{prettyPhone(CLINIC.appointmentPhone)}</span>
            </a>
          )}
        </div>
      ) : null}
      {error.detail && (
        <p className={`mt-2 text-xs ${dark ? "text-paper/55" : "text-ember-deep/70"}`}>
          {c.detail}: <span lang="en">{error.detail}</span>
        </p>
      )}
    </div>
  );
}
