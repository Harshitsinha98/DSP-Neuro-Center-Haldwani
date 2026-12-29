import type { Permission } from "@dsp/shared";
import { formatTime12, istNow } from "@dsp/shared";
import { Bell, CalendarCheck, ChartBar, ChecksIcon, ClipboardText, Gear, SignOut, Pill, Printer, SpeakerHigh, SpeakerSlash, Stethoscope, UserList, UsersThree, X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";
import { useAuth } from "../lib/auth";
import { post } from "../lib/api";
import { chime, useLive } from "../lib/live";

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
                Coming
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Prescriptions the doctor signed with "print at reception". One click prints. */
function PrintBanner() {
  const { prints } = useLive();
  const [gone, setGone] = useState<string[]>([]);
  const list = prints.filter((p) => !gone.includes(p.id));
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const fresh = list.filter((p) => !seen.current.has(p.id));
    fresh.forEach((p) => seen.current.add(p.id));
    if (fresh.length) chime();
  }, [list.map((p) => p.id).join()]);
  const done = (id: string) => {
    setGone((g) => [...g, id]);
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
            <a
              href={`/rx/${p.prescription_id}?print=1&job=${p.id}`}
              target="_blank"
              rel="noreferrer"
              onClick={() => done(p.id)}
              className="btn h-10 bg-paper px-4 text-ink hover:bg-white"
            >
              Print
            </a>
            <button type="button" onClick={() => done(p.id)} className="grid size-8 place-items-center rounded-full text-paper/50 hover:bg-white/10 hover:text-paper" aria-label="Dismiss">
              <X size={15} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

export default function Shell({ children }: { children: ReactNode }) {
  const { user, can, logout } = useAuth();
  const { myOpenTasks, soundOn, enableSound } = useLive();
  const loc = useLocation();
  const { departments } = useLive();
  // Doctors and admins only see "My tasks" if they were put in a department (e.g. also run X-ray).
  const showTasks = user?.role === "staff" || departments.some((d) => d !== "reception");
  // Doctor console is for doctors (a doctor profile), not for the IT admin.
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => (!i.perm || can(i.perm)) && (i.badge !== "tasks" || showTasks) && (i.to !== "/doctor" || user?.isDoctor)) })).filter((g) => g.items.length);
  const flat = groups.flatMap((g) => g.items);
  const current = flat.find((i) => loc.pathname === i.to || (i.to !== "/" && loc.pathname.startsWith(i.to)));
  const mobile = flat.slice(0, 5);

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
              <span className="live-dot" aria-hidden="true" /> Live · <Clock />
            </p>
          </div>
        </div>
        <nav className="mt-8 flex-1 space-y-6 overflow-y-auto" aria-label="Main">
          {groups.map((g) => (
            <div key={g.group}>
              <p className="px-3 text-[0.68rem] font-semibold tracking-[0.14em] text-paper/35 uppercase">{g.group}</p>
              <div className="mt-2 space-y-0.5">
                {g.items.map(({ to, label, icon: Icon, badge }) => (
                  <NavLink key={to} to={to} className="relative block">
                    {({ isActive }) => (
                      <span className={`relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[0.93rem] font-medium transition-colors ${isActive ? "text-ink" : "text-paper/70 hover:bg-white/5 hover:text-paper"}`}>
                        {isActive && <motion.span layoutId="nav-active" className="absolute inset-0 rounded-xl bg-paper" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
                        <Icon size={20} weight={isActive ? "fill" : "regular"} className="relative" aria-hidden="true" />
                        <span className="relative flex-1">{label}</span>
                        {badge === "tasks" && myOpenTasks > 0 && <span className="num relative grid h-5 min-w-5 place-items-center rounded-full bg-ember px-1.5 text-[0.7rem] font-bold text-white">{myOpenTasks}</span>}
                      </span>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <button type="button" onClick={enableSound} className={`mb-3 flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold ${soundOn ? "text-paper/45" : "bg-amber/20 text-amber-soft"}`}>
          {soundOn ? <SpeakerHigh size={16} /> : <SpeakerSlash size={16} />}
          {soundOn ? "Alerts sound on" : "Tap to turn on alert sound"}
        </button>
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
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between bg-ink px-4 py-3 text-paper md:hidden">
        <div className="flex items-center gap-2.5">
          <img src="/icon.svg" alt="" className="size-8 rounded-lg ring-1 ring-white/10" />
          <div className="leading-tight">
            <p className="text-sm font-semibold">{current?.label ?? "DSP Staff"}</p>
            <p className="flex items-center gap-1.5 text-[0.7rem] text-paper/50">
              <span className="live-dot" aria-hidden="true" /> <Clock />
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {!soundOn && (
            <button type="button" onClick={enableSound} className="grid size-9 place-items-center rounded-full bg-amber/25 text-amber-soft" aria-label="Turn on alert sound">
              <SpeakerSlash size={18} />
            </button>
          )}
          <button type="button" onClick={logout} className="grid size-9 place-items-center rounded-full text-paper/70" aria-label="Log out">
            <SignOut size={18} />
          </button>
        </div>
      </header>

      <main className="min-w-0 px-4 pt-5 pb-28 md:px-8 md:pt-8 md:pb-12">
        <div className="mx-auto max-w-[90rem]">{children}</div>
      </main>

      <nav
        aria-label="Main"
        className="fixed inset-x-2 bottom-2 z-40 grid rounded-2xl bg-ink/95 p-1 text-paper shadow-[0_20px_40px_-20px_rgba(0,0,0,0.6)] backdrop-blur md:hidden"
        style={{ gridTemplateColumns: `repeat(${mobile.length}, 1fr)`, marginBottom: "env(safe-area-inset-bottom)" }}
      >
        {mobile.map(({ to, label, icon: Icon, badge }) => (
          <NavLink key={to} to={to} className="relative">
            {({ isActive }) => (
              <span className={`relative flex flex-col items-center gap-0.5 rounded-xl py-2 text-[0.65rem] font-semibold ${isActive ? "text-ink" : "text-paper/60"}`}>
                {isActive && <motion.span layoutId="mnav" className="absolute inset-0 rounded-xl bg-paper" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
                <Icon size={21} weight={isActive ? "fill" : "regular"} className="relative" aria-hidden="true" />
                <span className="relative">{label.replace(" console", "")}</span>
                {badge === "tasks" && myOpenTasks > 0 && <span className="num absolute top-1 right-[22%] grid h-4 min-w-4 place-items-center rounded-full bg-ember px-1 text-[0.6rem] font-bold text-white">{myOpenTasks}</span>}
              </span>
            )}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
