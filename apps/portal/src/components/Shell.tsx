import type { Permission } from "@dsp/shared";
import { CalendarCheck, ChartBar, Gear, SignOut, UserList, UsersThree } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { NavLink } from "react-router";
import { useAuth } from "../lib/auth";

const NAV: { to: string; label: string; icon: typeof CalendarCheck; perm: Permission }[] = [
  { to: "/", label: "Bookings", icon: CalendarCheck, perm: "bookings.view" },
  { to: "/patients", label: "Patients", icon: UserList, perm: "patients.view" },
  { to: "/reports", label: "Reports", icon: ChartBar, perm: "reports.view" },
  { to: "/staff", label: "Staff", icon: UsersThree, perm: "staff.manage" },
  { to: "/settings", label: "Settings", icon: Gear, perm: "settings.manage" },
];

const ROLE_LABEL = { admin: "Admin", doctor: "Doctor", staff: "Staff" } as const;

export default function Shell({ children }: { children: ReactNode }) {
  const { user, can, logout } = useAuth();
  const items = NAV.filter((n) => can(n.perm));
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15.5rem_1fr]">
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-rule bg-card px-4 py-6 md:flex">
        <div className="flex items-center gap-2.5 px-2">
          <img src="/icon.svg" alt="" className="size-8 rounded-lg" />
          <div className="leading-tight">
            <p className="font-semibold">DSP Neuro Center</p>
            <p className="text-xs text-faint">Staff portal</p>
          </div>
        </div>
        <nav className="mt-8 flex-1 space-y-1" aria-label="Main">
          {items.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3 py-2.5 text-[0.95rem] font-medium transition-colors ${isActive ? "bg-ink text-paper" : "text-ink-2 hover:bg-paper-2"}`
              }
            >
              <Icon size={20} weight="regular" aria-hidden="true" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="rounded-2xl bg-paper-2 p-3">
          <p className="truncate text-sm font-semibold">{user?.name}</p>
          <p className="text-xs text-muted">
            {user ? ROLE_LABEL[user.role] : ""}
            {user?.staffType ? ` · ${user.staffType}` : ""}
          </p>
          <button type="button" onClick={logout} className="mt-3 flex items-center gap-2 text-sm font-semibold text-muted hover:text-ink">
            <SignOut size={16} /> Log out
          </button>
        </div>
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-rule bg-paper/90 px-4 py-3 backdrop-blur md:hidden">
        <div className="flex items-center gap-2">
          <img src="/icon.svg" alt="" className="size-7 rounded-lg" />
          <span className="font-semibold">DSP Staff</span>
        </div>
        <button type="button" onClick={logout} className="flex items-center gap-1.5 text-sm font-medium text-muted" aria-label="Log out">
          {user?.name.replace(/^Dr\.?\s*/i, "").split(" ")[0]} <SignOut size={16} />
        </button>
      </header>

      <main className="min-w-0 px-4 pt-5 pb-28 md:px-8 md:pt-8 md:pb-12">
        <div className="mx-auto max-w-6xl">{children}</div>
      </main>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 grid border-t border-rule bg-card/95 backdrop-blur md:hidden"
        style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)`, paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {items.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2.5 text-[0.7rem] font-semibold ${isActive ? "text-ember" : "text-muted"}`}>
            {({ isActive }) => (
              <>
                <Icon size={22} weight={isActive ? "fill" : "regular"} aria-hidden="true" />
                {label}
              </>
            )}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
