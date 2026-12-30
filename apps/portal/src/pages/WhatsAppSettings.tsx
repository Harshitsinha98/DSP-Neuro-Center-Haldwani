import { formatTime12, istNow } from "@dsp/shared";
import { CheckCircle, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Empty, Field, Skeleton, useAsync, useDialog, useToast } from "../components/ui";
import { api, get, post } from "../lib/api";
import { useAuth } from "../lib/auth";

type Status = {
  cronLastRun: string | null;
  whatsapp: { connected: boolean; displayPhone?: string; verifiedName?: string; wabaId?: string; connectedAt?: string; onboardingType?: string };
  embeddedSignup: { appId: string; configId: string; graphVersion: string } | null;
  last30Days: { kind: string; status: string; n: number }[];
};

declare global {
  interface Window {
    FB?: any;
    fbAsyncInit?: () => void;
  }
}

let sdkPromise: Promise<any> | null = null;
/** Load and init the Meta JS SDK once. Rejects (instead of hanging) if it is blocked. */
function loadFacebookSdk(appId: string, version: string): Promise<any> {
  if (window.FB) {
    window.FB.init({ appId, cookie: true, xfbml: false, version });
    return Promise.resolve(window.FB);
  }
  sdkPromise ??= new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Facebook login did not load. Check your internet or ad-blocker and reload the page.")), 15_000);
    const s = document.createElement("script");
    s.id = "meta-jssdk";
    s.src = "https://connect.facebook.net/en_US/sdk.js";
    s.async = true;
    s.defer = true;
    s.crossOrigin = "anonymous";
    s.onload = () => {
      clearTimeout(timer);
      if (!window.FB) return reject(new Error("Facebook login could not start"));
      window.FB.init({ appId, cookie: true, xfbml: false, version });
      resolve(window.FB);
    };
    s.onerror = () => {
      clearTimeout(timer);
      sdkPromise = null;
      reject(new Error("Facebook login could not be loaded"));
    };
    document.body.appendChild(s);
  });
  return sdkPromise;
}

const REJECT_HELP: Record<string, string> = {
  INVALID_FORMAT: "INVALID_FORMAT · wording or variables are formatted in a way Meta does not accept",
  TAG_CONTENT_MISMATCH: "TAG_CONTENT_MISMATCH · Meta thinks the text does not match the Utility category",
  INCORRECT_CATEGORY: "INCORRECT_CATEGORY · Meta thinks this should be a different category",
  PROMOTIONAL: "PROMOTIONAL · Meta read the text as marketing",
  ABUSIVE_CONTENT: "ABUSIVE_CONTENT",
  SCAM: "SCAM · usually triggered by links or by a new, unverified business",
};

const KIND_LABEL: Record<string, string> = {
  booking_confirmation: "Booking confirmation",
  booking_cancelled: "Booking cancelled",
  turn_soon: "Your turn is coming",
  booking_rescheduled: "Booking date changed",
  reminder_day_before: "Day-before reminder",
  reminder_same_day: "Same-day reminder",
  followup_due: "Follow-up reminder",
  followup_missed: "Missed follow-up",
  validity_ending: "Validity ending",
  prescription_ready: "Prescription sent",
};

/**
 * Connects the clinic's own WhatsApp Business number through the CodeSkate
 * Meta app (Tech Provider) using Embedded Signup.
 */
export default function WhatsAppSettings() {
  const dialog = useDialog();
  const { can } = useAuth();
  const toast = useToast();
  const st = useAsync(() => get<Status>("/whatsapp"), []);
  const [pin, setPin] = useState("");
  const [coexist, setCoexist] = useState(true);
  const [busy, setBusy] = useState(false);
  const flow = useRef<{ code: string | null; signup: { wabaId: string; phoneNumberId: string; onboardingType: "business_app" | "cloud_api" } | null; done: boolean; timer?: ReturnType<typeof setTimeout> }>({ code: null, signup: null, done: false });
  const [message, setMessage] = useState<string | null>(null);
  const log = useAsync(() => get<{ log: any[] }>("/whatsapp/log"), []);
  const [templates, setTemplates] = useState<{ name: string; status: string; category?: string; previous_category?: string; rejected_reason?: string }[] | null>(null);
  const [catalog, setCatalog] = useState<{ name: string; kind: string; category: string; body: string }[]>([]);
  const [tplBusy, setTplBusy] = useState<string | null>(null);
  const loadTemplates = () =>
    get<{ templates: NonNullable<typeof templates>; catalog: typeof catalog }>("/whatsapp/templates")
      .then((r) => {
        setTemplates(r.templates);
        setCatalog(r.catalog ?? []);
      })
      .catch(() => setTemplates([]));

  useEffect(() => {
    if (st.data?.whatsapp.connected) loadTemplates();
  }, [st.data?.whatsapp.connected]);

  // Preload the SDK so FB.login runs inside the click and the popup is not blocked.
  useEffect(() => {
    const es = st.data?.embeddedSignup;
    if (es && !st.data?.whatsapp.connected) loadFacebookSdk(es.appId, es.graphVersion).catch((e) => setMessage(e.message));
  }, [st.data?.embeddedSignup?.appId, st.data?.whatsapp.connected]);

  if (!st.data) return <Skeleton className="h-72" />;
  const { whatsapp, embeddedSignup } = st.data;
  const admin = can("settings.whatsapp");

  function stop(msg: string | null) {
    clearTimeout(flow.current.timer);
    window.removeEventListener("message", onMeta);
    flow.current.done = true;
    setBusy(false);
    setMessage(msg);
  }

  async function finishIfReady() {
    const f = flow.current;
    if (f.done || !f.code || !f.signup?.wabaId) return;
    if (f.signup.onboardingType === "cloud_api" && !f.signup.phoneNumberId) return;
    if (f.signup.onboardingType === "cloud_api" && !/^\d{6}$/.test(pin)) return stop("This is a new number, so Meta needs a 6-digit PIN. Choose “New number”, enter a PIN and connect again.");
    f.done = true;
    window.removeEventListener("message", onMeta);
    clearTimeout(f.timer);
    setMessage("Meta finished. Saving the connection…");
    try {
      const r = await post<{ displayPhone: string }>("/whatsapp/connect", {
        code: f.code,
        wabaId: f.signup.wabaId,
        phoneNumberId: f.signup.phoneNumberId || undefined,
        onboardingType: f.signup.onboardingType,
        pin: f.signup.onboardingType === "cloud_api" ? pin : undefined,
      });
      toast(`Connected ${r.displayPhone}`);
      setMessage(null);
      st.reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function onMeta(event: MessageEvent) {
    let host = "";
    try {
      host = new URL(event.origin).hostname;
    } catch {
      return;
    }
    if (!(host === "facebook.com" || host.endsWith(".facebook.com"))) return;
    let payload: any;
    try {
      payload = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
    } catch {
      return;
    }
    if (payload?.type !== "WA_EMBEDDED_SIGNUP") return;
    const d = payload.data ?? {};
    if (payload.event === "FINISH" || payload.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") {
      flow.current.signup = {
        wabaId: String(d.waba_id ?? ""),
        phoneNumberId: String(d.phone_number_id ?? ""),
        onboardingType: payload.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" ? "business_app" : "cloud_api",
      };
      finishIfReady();
    } else if (payload.event === "FINISH_ONLY_WABA") {
      stop("Meta finished without a phone number. Connect again and add or pick a phone number.");
    } else if (payload.event === "CANCEL" || payload.event === "ERROR") {
      stop(d.error_message ? `Meta reported: ${d.error_message}` : "The WhatsApp window was closed before finishing.");
    }
  }

  function connect() {
    if (!embeddedSignup) return;
    if (!coexist && !/^\d{6}$/.test(pin)) return toast("Choose a 6-digit PIN first", "error");
    if (!window.FB) {
      setMessage("Facebook login is still loading. Wait a few seconds and press Connect again.");
      loadFacebookSdk(embeddedSignup.appId, embeddedSignup.graphVersion).catch((e) => setMessage(e.message));
      return;
    }
    flow.current = { code: null, signup: null, done: false };
    setBusy(true);
    setMessage("Finish the steps in the Facebook window…");
    window.addEventListener("message", onMeta);
    // Safety net: never leave the button stuck on "Connecting".
    flow.current.timer = setTimeout(() => !flow.current.done && stop("Timed out waiting for Facebook. If the window did not open, allow pop-ups for this site and try again."), 10 * 60_000);
    // Must be a plain (non-async) callback: the Facebook SDK rejects async functions.
    window.FB.login(
      (response: any) => {
        const code = response?.authResponse?.code;
        if (!code) {
          // Give a late FINISH/CANCEL message a moment to arrive before giving up.
          setTimeout(() => !flow.current.done && !flow.current.code && stop("Facebook did not return a login code. Complete all steps in the window and try again."), 1500);
          return;
        }
        flow.current.code = code;
        finishIfReady();
        // Code arrived but no FINISH event yet: wait up to 20 s for it.
        setTimeout(() => !flow.current.done && stop("Meta did not send the WhatsApp account details. Try Connect again."), 20_000);
      },
      {
        config_id: embeddedSignup.configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, featureType: coexist ? "whatsapp_business_app_onboarding" : "", sessionInfoVersion: "3" },
      },
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
      <section className="card p-5">
        {whatsapp.connected ? (
          <>
            <div className="flex items-start gap-3">
              <CheckCircle size={28} weight="fill" className="text-sage" />
              <div>
                <p className="font-semibold">Connected: {whatsapp.verifiedName}</p>
                <p className="num text-muted">{whatsapp.displayPhone}</p>
                <p className="mt-1 text-xs text-faint">
                  WABA {whatsapp.wabaId} · {whatsapp.onboardingType === "business_app" ? "shared with WhatsApp Business app" : "Cloud API only"}
                </p>
              </div>
            </div>
            <div className="mt-6">
              <TemplateList
                admin={admin}
                templates={templates}
                catalog={catalog}
                busy={tplBusy}
                onSubmit={async (names) => {
                  setTplBusy(names?.join(",") ?? "all");
                  try {
                    const r = await post<{ results: { name: string; ok: boolean; detail: string }[] }>("/whatsapp/templates", names ? { names } : {});
                    const failed = r.results.filter((x) => !x.ok);
                    if (!r.results.length) toast("All templates are already on Meta", "info");
                    else toast(failed.length ? `${failed[0]!.name}: ${failed[0]!.detail}` : `Submitted ${r.results.length} to Meta`, failed.length ? "error" : "ok");
                    await loadTemplates();
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e), "error");
                  } finally {
                    setTplBusy(null);
                  }
                }}
                onDelete={async (name) => {
                  if (!(await dialog.confirm({ title: `Delete ${name} from Meta?`, body: "Meta does not allow the same name again for 30 days.", confirm: "Delete template", danger: true }))) return;
                  setTplBusy(name);
                  try {
                    await api(`/whatsapp/templates/${name}`, { method: "DELETE" });
                    toast(`Deleted ${name}`);
                    await loadTemplates();
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e), "error");
                  } finally {
                    setTplBusy(null);
                  }
                }}
              />
            </div>
            {admin && (
              <button
                type="button"
                className="btn btn-danger btn-sm mt-6"
                onClick={async () => {
                  if (!(await dialog.confirm({ title: "Disconnect WhatsApp?", body: "Reminders stop until it is connected again.", confirm: "Disconnect", danger: true }))) return;
                  await post("/whatsapp/disconnect");
                  st.reload();
                }}
              >
                Disconnect
              </button>
            )}
          </>
        ) : (
          <>
            <WhatsappLogo size={36} className="text-sage" />
            <h2 className="mt-3 text-lg font-semibold">Connect the clinic's WhatsApp</h2>
            <p className="mt-1 text-sm text-muted">Patients confirm bookings by sending one WhatsApp message, and reminders go out automatically from this number.</p>
            {!embeddedSignup ? (
              <p className="mt-4 rounded-xl bg-amber-soft px-4 py-3 text-sm text-ink-2">The server is missing META_APP_ID or META_ES_CONFIG_ID. Ask your developer to set them.</p>
            ) : !admin ? (
              <p className="mt-4 text-sm text-muted">Only the admin can connect WhatsApp.</p>
            ) : (
              <div className="mt-5 space-y-4">
                <div className="grid gap-2 sm:grid-cols-2">
                  <button type="button" onClick={() => setCoexist(true)} aria-pressed={coexist} className={`rounded-xl p-4 text-left ring-1 ${coexist ? "bg-ink text-paper ring-ink" : "ring-rule hover:ring-ink"}`}>
                    <p className="font-semibold">Use existing WhatsApp Business app number</p>
                    <p className={`mt-1 text-sm ${coexist ? "text-paper/70" : "text-muted"}`}>Keep chatting on the phone app as before.</p>
                  </button>
                  <button type="button" onClick={() => setCoexist(false)} aria-pressed={!coexist} className={`rounded-xl p-4 text-left ring-1 ${!coexist ? "bg-ink text-paper ring-ink" : "ring-rule hover:ring-ink"}`}>
                    <p className="font-semibold">New number (not on WhatsApp)</p>
                    <p className={`mt-1 text-sm ${!coexist ? "text-paper/70" : "text-muted"}`}>A fresh SIM or the clinic landline.</p>
                  </button>
                </div>
                {!coexist && (
                  <Field label="Choose a 6-digit two-step PIN" hint="Write it down. Meta asks for it if the number is moved later.">
                    <input className="input num max-w-40" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
                  </Field>
                )}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-ember" disabled={busy} onClick={connect}>
                    {busy ? "Connecting…" : "Connect with Facebook"}
                  </button>
                  {busy && (
                    <button type="button" className="btn btn-ghost" onClick={() => stop(null)}>
                      Cancel
                    </button>
                  )}
                </div>
                {message && <p role="status" className="rounded-xl bg-paper-2 px-4 py-3 text-sm text-ink-2">{message}</p>}
                <p className="text-xs text-faint">Facebook opens in a pop-up. If nothing opens, allow pop-ups for this site. The site address must be in the Meta app's allowed domains.</p>
              </div>
            )}
          </>
        )}
      </section>

      <section className="card h-fit p-5">
        <p className={`mb-4 rounded-xl px-3 py-2 text-xs font-semibold ${st.data.cronLastRun && Date.now() - new Date(st.data.cronLastRun).getTime() < 40 * 60_000 ? "bg-sage-soft text-sage" : "bg-ember-soft text-ember-deep"}`}>
          Reminder job (every 15 min): {st.data.cronLastRun ? `last ran ${Math.max(0, Math.round((Date.now() - new Date(st.data.cronLastRun).getTime()) / 60_000))} min ago` : "has not run yet"}
        </p>
        <p className="font-semibold">Last 30 days</p>
        {st.data.last30Days.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No messages yet.</p>
        ) : (
          <ul className="mt-3 space-y-1.5 text-sm">
            {st.data.last30Days.map((r) => (
              <li key={`${r.kind}-${r.status}`} className="flex justify-between">
                <span>
                  {KIND_LABEL[r.kind] ?? r.kind} <span className="text-faint">· {r.status}</span>
                </span>
                <span className="num font-semibold">{r.n}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-6 font-semibold">Recent</p>
        {!log.data?.log.length ? (
          <Empty title="Nothing sent yet" />
        ) : (
          <ul className="mt-2 max-h-80 divide-y divide-rule overflow-y-auto text-sm">
            {log.data.log.slice(0, 40).map((n) => (
              <li key={n.id} className="py-2">
                <p className="flex justify-between gap-2">
                  <span className="truncate font-medium">{n.patient_name}</span>
                  <span className={n.status === "sent" ? "text-sage" : n.status === "failed" ? "text-ember-deep" : "text-muted"}>{n.status}</span>
                </p>
                <p className="text-xs text-faint">
                  {KIND_LABEL[n.kind] ?? n.kind} · {istNow(new Date(n.scheduled_at)).date} {formatTime12(`${String(Math.floor(istNow(new Date(n.scheduled_at)).minutes / 60)).padStart(2, "0")}:${String(istNow(new Date(n.scheduled_at)).minutes % 60).padStart(2, "0")}`)}
                  {n.last_error ? ` · ${n.last_error}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

type MetaTpl = { name: string; status: string; category?: string; previous_category?: string; rejected_reason?: string };
type CatTpl = { name: string; kind: string; category: string; body: string };

const KIND_TITLE: Record<string, string> = {
  booking_confirmation: "Booking confirmation",
  booking_cancelled: "Booking cancelled",
  booking_rescheduled: "Booking date changed",
  reminder_day_before: "Day-before reminder",
  reminder_same_day: "Same-day reminder",
  followup_due: "Follow-up reminder",
  followup_missed: "Missed follow-up",
  validity_ending: "Validity ending",
  prescription_ready: "Prescription sent",
  login_otp: "Patient login code",
};

function TemplateList({ admin, templates, catalog, busy, onSubmit, onDelete }: { admin: boolean; templates: MetaTpl[] | null; catalog: CatTpl[]; busy: string | null; onSubmit: (names?: string[]) => void; onDelete: (name: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!templates) return <Skeleton className="mt-4 h-40" />;
  const onMeta = new Map(templates.map((t) => [t.name, t]));
  const ours = new Set(catalog.map((c) => c.name));
  const missing = catalog.filter((c) => !onMeta.has(c.name));
  const old = templates.filter((t) => !ours.has(t.name));
  const tone = (st?: string) => (st === "APPROVED" ? "text-sage" : st === "REJECTED" || st === "PAUSED" || st === "DISABLED" ? "text-ember-deep" : st ? "text-amber" : "text-faint");
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-semibold">Message templates</p>
        {admin && missing.length > 0 && (
          <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => onSubmit()}>
            {busy === "all" ? "Submitting…" : `Submit ${missing.length} not on Meta`}
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-faint">Meta reviews each template, usually within minutes to a day. Approved ones start sending automatically.</p>
      <ul className="mt-3 divide-y divide-rule">
        {catalog.map((c) => {
          const m = onMeta.get(c.name);
          const canResubmit = !m || m.status === "REJECTED";
          return (
            <li key={c.name} className="py-2.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={() => setOpen(open === c.name ? null : c.name)} className="text-left">
                  <span className="block font-semibold">{KIND_TITLE[c.kind] ?? c.kind}</span>
                  <span className="font-mono text-xs text-muted">{c.name}</span>
                </button>
                <span className="flex items-center gap-2">
                  <span className={`text-xs font-semibold ${tone(m?.status)}`}>{m?.status ?? "NOT SUBMITTED"}</span>
                  {admin && canResubmit && !m && (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => onSubmit([c.name])}>
                      {busy === c.name ? "…" : "Submit"}
                    </button>
                  )}
                  {admin && m && m.status !== "APPROVED" && (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => onDelete(c.name)}>
                      Delete
                    </button>
                  )}
                </span>
              </div>
              {m?.rejected_reason && m.rejected_reason !== "NONE" && <p className="mt-1 text-xs text-ember-deep">Meta's reason: {REJECT_HELP[m.rejected_reason] ?? m.rejected_reason}</p>}
              {m?.previous_category && m.previous_category !== m.category && <p className="mt-1 text-xs text-amber">Meta changed the category from {m.previous_category} to {m.category}.</p>}
              {open === c.name && <p className="mt-2 rounded-xl bg-paper-2 p-3 text-xs whitespace-pre-wrap text-ink-2">{c.body}</p>}
            </li>
          );
        })}
      </ul>
      {old.length > 0 && (
        <div className="mt-4 rounded-2xl bg-paper-2 p-3">
          <p className="text-xs font-semibold text-muted">Old versions on Meta (not used any more, safe to delete)</p>
          <ul className="mt-2 space-y-1.5">
            {old.map((t) => (
              <li key={t.name} className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono">{t.name}</span>
                <span className="flex items-center gap-2">
                  <span className={`font-semibold ${tone(t.status)}`}>{t.status}</span>
                  {admin && (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => onDelete(t.name)}>
                      {busy === t.name ? "…" : "Delete"}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
