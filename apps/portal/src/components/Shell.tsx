import { MadeBy, PoweredByInfiskies } from "@dsp/ui";
import { VersionLine } from "../lib/pwa";
import type { Permission } from "@dsp/shared";
import { formatTime12, istNow } from "@dsp/shared";
import { Bell, BellRinging, CalendarCheck, ChartBar, ChecksIcon, ClipboardText, DotsThreeOutline, Gear, Pill, Printer, SignOut, SpeakerHigh, SpeakerSlash, Stethoscope, UserList, UsersThree, WarningCircle, WifiSlash, X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { ApiError, get, post } from "../lib/api";
import { useAuth } from "../lib/auth";
import { isBusy } from "../lib/busy";
import { chime, useLive } from "../lib/live";
import { Sheet, useToast } from "./ui";

type Item = { to: string; label: string; icon: typeof CalendarCheck; perm?: Permission; badge?: "tasks"; staffOnlyHide?: boolean };

const NAV: { group: string; items: Item[] }[] = [
  {
    group: "Today",
    items: [
      { to: "/doctor", label: "Doctor console", icon: Stethoscope, perm: "records.clinical" },
      { to: "/desk", label: "Front desk", icon: ClipboardText, perm: "frontdesk.manage" },
      { to: "/tasks", label: "My tasks", icon: ChecksIcon, badge: "tasks" },
      { to: "/pharmacy", label: "Pharmacy", icon: Pill, perm: "pharmacy.manage" },
      { to: "/bookings", label: "Bookings", icon: CalendarCheck, perm: "bookings.view" },
    ],
  },
  {
    group: "Records",
    items: [
      { to: "/patients", label: "Patients", icon: UserList, perm: "patients.view" },
      { to: "/reports", label: "Reports", icon: ChartBar, perm: "reports.view" },
    ],
  },
  {
    group: "Clinic",
    items: [
      { to: "/staff", label: "Staff", icon: UsersThree, perm: "staff.manage" },
      { to: "/settings", label: "Settings", icon: Gear, perm: "settings.manage" },
    ],
  },
];

const ROLE_LABEL = { admin: "Admin", doctor: "Doctor", staff: "Staff" } as const;

/** Items on the phone's bottom bar before the rest go under "More". */
const BAR_ITEMS = 4;

function Clock() {
  const [now, setNow] = useState(istNow());
  useEffect(() => {
    const id = setInterval(() => setNow(istNow()), 15_000);
    return () => clearInterval(id);
  }, []);
  const hh = String(Math.floor(now.minutes / 60)).padStart(2, "0");
  const mm = String(now.minutes % 60).padStart(2, "0");
  return <span className="num">{formatTime12(`${hh}:${mm}`)}</span>;
}

function LiveDot() {
  const { offline } = useLive();
  return <span className={`live-dot ${offline ? "off" : ""}`} aria-label={offline ? "Not connected" : "Live"} role="img" />;
}

function BuzzBanner() {
  const { buzzes, ack } = useLive();
  const b = buzzes[0];
  return (
    <AnimatePresence>
      {b && (
        <motion.div
          key={b.id}
          initial={{ y: -120, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -120, opacity: 0 }}
          transition={{ type: "spring", stiffness: 380, damping: 30 }}
          className="fixed inset-x-3 top-3 z-[90] md:left-[17rem] md:right-6"
          role="alertdialog"
          aria-live="assertive"
        >
          <div className="relative overflow-hidden rounded-3xl bg-ember p-4 text-white shadow-[0_30px_60px_-20px_rgba(214,67,28,0.7)] sm:p-5">
            <motion.div className="absolute inset-0 bg-white/15" animate={{ opacity: [0, 0.6, 0] }} transition={{ duration: 1.4, repeat: Infinity }} />
            <div className="relative flex flex-wrap items-center gap-4">
              <span className="relative grid size-12 shrink-0 place-items-center rounded-full bg-white text-ember">
                <span className="ping absolute inset-0 rounded-full text-white" />
                <Bell size={24} weight="fill" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-white/80 sm:text-sm">{b.from_name} is calling you in the cabin</p>
                <p className="display text-lg leading-tight sm:text-3xl">{b.message}</p>
              </div>
              <button type="button" onClick={() => ack(b.id)} className="btn h-12 bg-white px-6 text-base text-ember hover:bg-paper">
                Coming · आ रहे हैं
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * Prescriptions the doctor signed with "print at reception". One click prints.
 * The job is marked printed by the print page after its print dialog ran
 * (RxView, ?job=); here it is only hidden for a while. If the window was
 * blocked or the print never happened, it comes back.
 */
function PrintBanner() {
  const { prints } = useLive();
  const toast = useToast();
  const [hidden, setHidden] = useState<Record<string, number>>({});
  const [, tick] = useState(0);
  const now = Date.now();
  const list = prints.filter((p) => !(hidden[p.id] && hidden[p.id]! > now));
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const fresh = list.filter((p) => !seen.current.has(p.id));
    fresh.forEach((p) => seen.current.add(p.id));
    if (fresh.length) chime();
  }, [list.map((p) => p.id).join()]);
  // Re-check hidden jobs now and then so an unprinted one shows again.
  useEffect(() => {
    if (!Object.keys(hidden).length) return;
    const id = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, [hidden]);
  const hide = (id: string, ms: number) => setHidden((h) => ({ ...h, [id]: Date.now() + ms }));
  const open = (p: (typeof prints)[number]) => {
    const w = window.open(`/rx/${p.prescription_id}?print=1&job=${p.id}`, "_blank");
    if (!w) {
      toast("The print window was blocked. Allow pop-ups for this site, then press Print again.", "error");
      return;
    }
    w.opener = null;
    // The print page marks it done; if not printed in 2 minutes it shows here again.
    hide(p.id, 2 * 60_000);
  };
  const dismiss = (id: string) => {
    hide(id, 24 * 3600_000);
    post(`/print-jobs/${id}/done`).catch(() => {});
  };
  return (
    <div className="no-print fixed right-3 bottom-24 z-[85] flex w-[min(24rem,calc(100vw-1.5rem))] flex-col gap-2 md:right-6 md:bottom-6">
      <AnimatePresence>
        {list.slice(0, 3).map((p) => (
          <motion.div key={p.id} layout initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 40, opacity: 0 }} className="flex items-center gap-3 rounded-2xl bg-ink p-3 pl-4 text-paper shadow-[0_24px_48px_-20px_rgba(0,0,0,0.7)]" role="status">
            <Printer size={24} weight="fill" className="shrink-0 text-ember" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{p.patient_name}</p>
              <p className="num text-xs text-paper/55">Prescription {p.number} · {formatTime12(new Date(new Date(p.created_at).getTime() + 5.5 * 3600_000).toISOString().slice(11, 16))}</p>
            </div>
            <button type="button" onClick={() => open(p)} className="btn h-10 bg-paper px-4 text-ink hover:bg-white">
              Print
            </button>
            <button type="button" onClick={() => dismiss(p.id)} className="grid size-8 place-items-center rounded-full text-paper/50 hover:bg-white/10 hover:text-paper" aria-label="Dismiss (already printed)">
              <X size={15} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** Red bar after a few failed polls; goes away by itself when the connection is back. */
function OfflineBanner() {
  const { offline } = useLive();
  if (!offline) return null;
  return (
    <div role="alert" className="no-print z-[60] flex items-center gap-2 bg-ember-deep px-4 py-2 text-sm font-semibold text-white md:sticky md:top-0">
      <WifiSlash size={18} className="shrink-0" />
      <span>No connection — board may be out of date. Retrying…</span>
    </div>
  );
}

/** A gentle note when the login is about to end (the API says when). */
function SessionWarning() {
  const { expiresAt, relogin } = useAuth();
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  if (!expiresAt) return null;
  const min = Math.round((expiresAt - Date.now()) / 60_000);
  if (min > 30 || min < 0) return null;
  return (
    <div role="status" className="no-print flex flex-wrap items-center gap-2 bg-amber-soft px-4 py-2 text-sm text-amber">
      <WarningCircle size={18} className="shrink-0" />
      <span className="flex-1">Your login ends in {Math.max(min, 1)} min. Save your work, or log in again now to keep going.</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => relogin()}>
        Log in again
      </button>
    </div>
  );
}

type SystemStatus = { cronLastRunAt?: string | null; cronOk?: boolean; whatsappFailed24h?: number; backupLastAt?: string | null; warnings?: string[] };

/** Admin only: problems with reminders, WhatsApp or backups (GET /api/system/status every 10 min). */
function SystemBanner() {
  const { user } = useAuth();
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem("dsp.sysDismissed") ?? "");
  const admin = user?.role === "admin";
  useEffect(() => {
    if (!admin) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const s = await get<SystemStatus>("/system/status");
        if (stop) return;
        setWarnings(s.warnings ?? derive(s));
      } catch (e) {
        // Not deployed yet (404) or not allowed: stay quiet and stop asking.
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return;
      }
      if (!stop) timer = setTimeout(load, 10 * 60_000);
    };
    load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [admin]);
  const key = warnings.join("|");
  if (!admin || !warnings.length || dismissed === key) return null;
  return (
    <div role="status" className="no-print flex items-start gap-2 bg-amber-soft px-4 py-2 text-sm text-amber">
      <WarningCircle size={18} className="mt-0.5 shrink-0" />
      <ul className="flex-1 space-y-0.5">
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
      <button
        type="button"
        className="grid size-7 shrink-0 place-items-center rounded-full hover:bg-white/60"
        aria-label="Dismiss"
        onClick={() => {
          sessionStorage.setItem("dsp.sysDismissed", key);
          setDismissed(key);
        }}
      >
        <X size={14} />
      </button>
    </div>
  );
}

/** Warnings from the raw fields, for an API that sends no `warnings` list. */
function derive(s: SystemStatus): string[] {
  const out: string[] = [];
  const age = (iso?: string | null) => (iso ? (Date.now() - Date.parse(iso)) / 60_000 : Infinity);
  if (s.cronOk === false || age(s.cronLastRunAt) > 30) out.push("Reminders/cron has not run for over 30 minutes");
  if ((s.whatsappFailed24h ?? 0) > 0) out.push(`${s.whatsappFailed24h} WhatsApp message(s) failed in the last 24 hours`);
  if (age(s.backupLastAt) > 2 * 1440) out.push("No backup in the last 2 days");
  return out;
}

/** "Turn on alerts": sound, notifications and web push for this device (asks permission, so only on a tap). */
function useAlertsButton() {
  const { soundOn, alerts, enableAlerts, enableSound } = useLive();
  const toast = useToast();
  const on = soundOn && (alerts === "on" || alerts === "disabled" || alerts === "unsupported");
  const run = async () => {
    if (alerts === "on" || alerts === "disabled" || alerts === "unsupported") return enableSound();
    const r = await enableAlerts();
    if (r === "denied") toast("Notifications are blocked for this site. Allow them in the browser's site settings.", "error");
    else if (r === "on") toast("Alerts on: this phone rings for buzzes and new tasks");
    else if (r === "disabled" || r === "unsupported") toast("Alert sound on. Phone notifications aren't available here.", "info");
  };
  const label = on ? "Alerts on" : alerts === "busy" ? "Turning on…" : alerts === "denied" ? "Alerts blocked" : "Turn on alerts";
  return { on, run, label, busy: alerts === "busy" };
}

function AlertsButton({ compact = false }: { compact?: boolean }) {
  const a = useAlertsButton();
  if (compact) {
    if (a.on) return null;
    return (
      <button type="button" onClick={a.run} disabled={a.busy} className="flex h-9 items-center gap-1.5 rounded-full bg-amber/25 px-3 text-xs font-semibold text-amber-soft" aria-label="Turn on alerts">
        <BellRinging size={16} /> Alerts
      </button>
    );
  }
  return (
    <button type="button" onClick={a.run} disabled={a.busy} className={`mb-3 flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold ${a.on ? "text-paper/45" : "bg-amber/20 text-amber-soft"}`}>
      {a.on ? <SpeakerHigh size={16} /> : <SpeakerSlash size={16} />}
      {a.label}
    </button>
  );
}

/** A tap on a push notification: go to its screen, unless something unsaved is open here. */
function useOpenFromPush() {
  const nav = useNavigate();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; url?: string } | null;
      if (d?.type !== "dsp-open" || !d.url || isBusy()) return;
      const u = new URL(d.url, location.origin);
      if (u.origin === location.origin && u.pathname !== location.pathname) nav(u.pathname + u.search);
    };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => navigator.serviceWorker.removeEventListener("message", onMsg);
  }, [nav]);
}

export default function Shell({ children }: { children: ReactNode }) {
  const { user, can, logout } = useAuth();
  const { myOpenTasks, departments } = useLive();
  const loc = useLocation();
  const [more, setMore] = useState(false);
  const alerts = useAlertsButton();
  useOpenFromPush();
  // Doctors and admins only see "My tasks" if they were put in a department (e.g. also run X-ray).
  const showTasks = user?.role === "staff" || departments.some((d) => d !== "reception");
  // Doctor console is for doctors (a doctor profile), not for the IT admin.
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => (!i.perm || can(i.perm)) && (i.badge !== "tasks" || showTasks) && (i.to !== "/doctor" || user?.isDoctor)) })).filter((g) => g.items.length);
  const flat = groups.flatMap((g) => g.items);
  const isAt = (to: string) => loc.pathname === to || (to !== "/" && loc.pathname.startsWith(`${to}/`)) || loc.pathname === to;
  const current = flat.find((i) => isAt(i.to));
  // Phone bar: four screens, the rest under "More" (all five fit when there are only five).
  const bar = flat.length <= BAR_ITEMS + 1 ? flat : flat.slice(0, BAR_ITEMS);
  const rest = flat.length <= BAR_ITEMS + 1 ? [] : flat.slice(BAR_ITEMS);
  const inMore = rest.some((i) => isAt(i.to));
  useEffect(() => setMore(false), [loc.pathname]);

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[16.5rem_1fr]">
      <BuzzBanner />
      <PrintBanner />
      <aside className="sticky top-0 hidden h-dvh flex-col bg-ink px-4 py-6 text-paper md:flex">
        <div className="flex items-center gap-3 px-2">
          <img src="/icon.svg" alt="" className="size-9 rounded-xl ring-1 ring-white/10" />
          <div className="leading-tight">
            <p className="display text-[1.05rem]">DSP Neuro Center</p>
            <p className="flex items-center gap-1.5 text-xs text-paper/50">
              <LiveDot /> Live · <Clock />
            </p>
          </div>
        </div>
        <PoweredByInfiskies light className="mt-2 ml-2" />
        <nav className="mt-8 flex-1 space-y-6 overflow-y-auto" aria-label="Main">
          {groups.map((g) => (
            <div key={g.group}>
              <p className="px-3 text-xs font-semibold tracking-[0.14em] text-paper/35 uppercase">{g.group}</p>
              <div className="mt-2 space-y-0.5">
                {g.items.map(({ to, label, icon: Icon, badge }) => (
                  <NavLink key={to} to={to} className="relative block">
                    {({ isActive }) => (
                      <span className={`relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[0.93rem] font-medium transition-colors ${isActive ? "text-ink" : "text-paper/70 hover:bg-white/5 hover:text-paper"}`}>
                        {isActive && <motion.span layoutId="nav-active" className="absolute inset-0 rounded-xl bg-paper" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
                        <Icon size={20} weight={isActive ? "fill" : "regular"} className="relative" aria-hidden="true" />
                        <span className="relative flex-1">{label}</span>
                        {badge === "tasks" && myOpenTasks > 0 && <span className="num relative grid h-5 min-w-5 place-items-center rounded-full bg-ember px-1.5 text-xs font-bold text-white">{myOpenTasks}</span>}
                      </span>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <AlertsButton />
        <div className="rounded-2xl bg-white/5 p-3 ring-1 ring-white/10">
          <p className="truncate text-sm font-semibold">{user?.name}</p>
          <p className="text-xs text-paper/50">
            {user ? ROLE_LABEL[user.role] : ""}
            {user?.staffType ? ` · ${user.staffType}` : ""}
          </p>
          <button type="button" onClick={logout} className="mt-3 flex items-center gap-2 text-sm font-semibold text-paper/60 hover:text-paper">
            <SignOut size={16} /> Log out
          </button>
        </div>
        <div className="mt-2 px-1">
          <VersionLine dark />
          <MadeBy className="mt-1.5 text-xs text-paper/40" />
        </div>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex items-center justify-between bg-ink px-4 py-3 text-paper md:hidden">
          <div className="flex items-center gap-2.5">
            <img src="/icon.svg" alt="" className="size-8 rounded-lg ring-1 ring-white/10" />
            <div className="leading-tight">
              <p className="text-sm font-semibold">{current?.label ?? "DSP Staff"}</p>
              <p className="flex items-center gap-1.5 text-xs text-paper/50">
                <LiveDot /> <Clock />
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <AlertsButton compact />
            <button type="button" onClick={logout} className="grid size-9 place-items-center rounded-full text-paper/70" aria-label="Log out">
              <SignOut size={18} />
            </button>
          </div>
        </header>

        <OfflineBanner />
        <SessionWarning />
        <SystemBanner />

        <main className="min-w-0 px-4 pt-5 pb-28 md:px-8 md:pt-8 md:pb-12">
          <div className="mx-auto max-w-[90rem]">{children}</div>
        </main>
      </div>

      <nav
        aria-label="Main"
        className="fixed inset-x-2 bottom-2 z-40 grid rounded-2xl bg-ink/95 p-1 text-paper shadow-[0_20px_40px_-20px_rgba(0,0,0,0.6)] backdrop-blur md:hidden"
        style={{ gridTemplateColumns: `repeat(${bar.length + (rest.length ? 1 : 0)}, 1fr)`, marginBottom: "env(safe-area-inset-bottom)" }}
      >
        {bar.map(({ to, label, icon: Icon, badge }) => (
          <NavLink key={to} to={to} className="relative">
            {({ isActive }) => (
              <span className={`relative flex flex-col items-center gap-0.5 rounded-xl py-2 text-xs font-semibold ${isActive ? "text-ink" : "text-paper/60"}`}>
                {isActive && <motion.span layoutId="mnav" className="absolute inset-0 rounded-xl bg-paper" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
                <Icon size={21} weight={isActive ? "fill" : "regular"} className="relative" aria-hidden="true" />
                <span className="relative whitespace-nowrap">{label.replace(" console", "")}</span>
                {badge === "tasks" && myOpenTasks > 0 && <span className="num absolute top-0.5 right-[18%] grid h-5 min-w-5 place-items-center rounded-full bg-ember px-1 text-xs font-bold text-white">{myOpenTasks}</span>}
              </span>
            )}
          </NavLink>
        ))}
        {rest.length > 0 && (
          <button type="button" onClick={() => setMore(true)} className="relative" aria-haspopup="dialog" aria-expanded={more}>
            <span className={`relative flex flex-col items-center gap-0.5 rounded-xl py-2 text-xs font-semibold ${inMore ? "bg-paper text-ink" : "text-paper/60"}`}>
              <DotsThreeOutline size={21} weight={inMore ? "fill" : "regular"} aria-hidden="true" />
              <span>More</span>
            </span>
          </button>
        )}
      </nav>

      <Sheet open={more} onClose={() => setMore(false)} title="More">
        <ul className="grid grid-cols-2 gap-2">
          {rest.map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <NavLink to={to} className={({ isActive }) => `flex items-center gap-3 rounded-2xl px-4 py-3.5 font-semibold ${isActive ? "bg-ink text-paper" : "bg-card ring-1 ring-rule hover:ring-ink"}`}>
                <Icon size={22} aria-hidden="true" />
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className="mt-5 space-y-2 border-t border-rule pt-4">
          <button type="button" className="btn btn-ghost w-full justify-start" onClick={alerts.run} disabled={alerts.busy || alerts.on}>
            <BellRinging size={18} /> {alerts.label}
          </button>
          <button type="button" className="btn btn-ghost w-full justify-start" onClick={logout}>
            <SignOut size={18} /> Log out{user ? ` (${user.name})` : ""}
          </button>
          <div className="px-1 pt-1">
            <VersionLine />
            <MadeBy className="mt-1.5 text-xs text-faint" />
            <PoweredByInfiskies className="mt-2" />
          </div>
        </div>
      </Sheet>
    </div>
  );
}
