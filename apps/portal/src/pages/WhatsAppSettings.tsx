import { formatTime12, istNow } from "@dsp/shared";
import { CheckCircle, WhatsappLogo } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Empty, Field, Skeleton, useAsync, useToast } from "../components/ui";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";

type Status = {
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

function loadFacebookSdk(appId: string, version: string) {
  return new Promise<void>((resolve) => {
    if (window.FB) return resolve();
    window.fbAsyncInit = () => {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve();
    };
    const s = document.createElement("script");
    s.src = "https://connect.facebook.net/en_US/sdk.js";
    s.async = true;
    s.defer = true;
    s.crossOrigin = "anonymous";
    document.body.appendChild(s);
  });
}

const KIND_LABEL: Record<string, string> = {
  booking_confirmation: "Booking confirmation",
  reminder_day_before: "Day-before reminder",
  reminder_same_day: "Same-day reminder",
  followup_due: "Follow-up reminder",
  followup_missed: "Missed follow-up",
  validity_ending: "Validity ending",
};

/**
 * Connects the clinic's own WhatsApp Business number through the CodeSkate
 * Meta app (Tech Provider) using Embedded Signup.
 */
export default function WhatsAppSettings() {
  const { can } = useAuth();
  const toast = useToast();
  const st = useAsync(() => get<Status>("/whatsapp"), []);
  const [pin, setPin] = useState("");
  const [coexist, setCoexist] = useState(true);
  const [busy, setBusy] = useState(false);
  const sessionInfo = useRef<{ waba_id?: string; phone_number_id?: string } | null>(null);
  const log = useAsync(() => get<{ log: any[] }>("/whatsapp/log"), []);
  const [templates, setTemplates] = useState<{ name: string; status: string }[] | null>(null);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!String(e.origin).endsWith("facebook.com")) return;
      try {
        const data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        if (data?.type === "WA_EMBEDDED_SIGNUP" && data.data) sessionInfo.current = data.data;
      } catch {}
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  useEffect(() => {
    if (st.data?.whatsapp.connected) get<{ templates: { name: string; status: string }[] }>("/whatsapp/templates").then((r) => setTemplates(r.templates)).catch(() => setTemplates([]));
  }, [st.data?.whatsapp.connected]);

  if (!st.data) return <Skeleton className="h-72" />;
  const { whatsapp, embeddedSignup } = st.data;
  const admin = can("settings.whatsapp");

  async function connect() {
    if (!embeddedSignup) return;
    if (!coexist && !/^\d{6}$/.test(pin)) return toast("Choose a 6-digit PIN first", "error");
    setBusy(true);
    await loadFacebookSdk(embeddedSignup.appId, embeddedSignup.graphVersion);
    window.FB.login(
      async (response: any) => {
        const code = response?.authResponse?.code;
        const info = sessionInfo.current;
        if (!code || !info?.waba_id) {
          setBusy(false);
          return toast("WhatsApp signup was not completed", "error");
        }
        try {
          const r = await post<{ displayPhone: string }>("/whatsapp/connect", {
            code,
            wabaId: info.waba_id,
            phoneNumberId: info.phone_number_id,
            onboardingType: coexist ? "business_app" : "cloud_api",
            pin: coexist ? undefined : pin,
          });
          toast(`Connected ${r.displayPhone}`);
          st.reload();
        } catch (e) {
          toast(e instanceof Error ? e.message : String(e), "error");
        } finally {
          setBusy(false);
        }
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
              <div className="flex items-center justify-between gap-3">
                <p className="font-semibold">Message templates</p>
                {admin && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={async () => {
                      try {
                        const r = await post<{ results: { name: string; ok: boolean; detail: string }[] }>("/whatsapp/templates");
                        const failed = r.results.filter((x) => !x.ok);
                        toast(failed.length ? `${failed.length} failed: ${failed[0]!.detail}` : "Templates submitted to Meta for approval", failed.length ? "error" : "ok");
                        const t = await get<{ templates: { name: string; status: string }[] }>("/whatsapp/templates");
                        setTemplates(t.templates);
                      } catch (e) {
                        toast(e instanceof Error ? e.message : String(e), "error");
                      }
                    }}
                  >
                    Submit templates
                  </button>
                )}
              </div>
              {templates && templates.length === 0 && <p className="mt-2 text-sm text-muted">No templates yet. Submit them once; Meta usually approves within minutes to a day.</p>}
              <ul className="mt-2 divide-y divide-rule">
                {templates?.map((t) => (
                  <li key={t.name} className="flex justify-between py-2 text-sm">
                    <span className="font-mono">{t.name}</span>
                    <span className={t.status === "APPROVED" ? "font-semibold text-sage" : t.status === "REJECTED" ? "font-semibold text-ember-deep" : "text-amber"}>{t.status}</span>
                  </li>
                ))}
              </ul>
            </div>
            {admin && (
              <button
                type="button"
                className="btn btn-danger btn-sm mt-6"
                onClick={async () => {
                  if (!confirm("Disconnect WhatsApp? Reminders will stop until it is connected again.")) return;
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
                <button type="button" className="btn btn-ember" disabled={busy} onClick={connect}>
                  {busy ? "Connecting…" : "Connect with Facebook"}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="card h-fit p-5">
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
