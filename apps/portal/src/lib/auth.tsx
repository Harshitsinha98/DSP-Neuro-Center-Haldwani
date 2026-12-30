import type { Permission } from "@dsp/shared";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Field, Sheet } from "../components/ui";
import { get, onAuthError, post, setReauth, type User } from "./api";
import { pushUnsubscribe } from "./push";

type AuthState = {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  can: (p: Permission) => boolean;
  /** When the session ends (ms since epoch), if the API says. */
  expiresAt: number | null;
  /** Open the "log in again" dialog now (e.g. from the expiry warning). */
  relogin: () => Promise<boolean>;
};

const Ctx = createContext<AuthState | null>(null);

type MeResponse = { user: User; expiresAt?: string };
const expiryOf = (r: MeResponse) => {
  const iso = r.expiresAt ?? r.user.expiresAt;
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  // The "log in again" dialog: resolves true after a good login, false if they log out instead.
  const [ask, setAsk] = useState<{ resolve: (ok: boolean) => void } | null>(null);
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  const refresh = useCallback(async () => {
    try {
      const r = await get<MeResponse>("/auth/me");
      setUser(r.user);
      setExpiresAt(expiryOf(r));
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const off = onAuthError((e) => {
      // A 401 that the dialog did not handle (no user, or they chose to log out).
      if (e.status === 401 && !userRef.current) setUser(null);
      if (e.code === "must_change_password") setUser((u) => (u ? { ...u, mustChangePassword: true } : u));
    });
    return () => {
      off();
    };
  }, [refresh]);

  const relogin = useCallback(() => new Promise<boolean>((resolve) => setAsk({ resolve })), []);

  // Only while someone is logged in does a 401 open the dialog; at app start it goes to the login page.
  useEffect(() => {
    setReauth(user ? relogin : null);
    return () => setReauth(null);
  }, [user?.id, relogin]);

  // Re-read the expiry now and then (sessions slide while used) without bothering anyone.
  useEffect(() => {
    if (!user) return;
    const id = setInterval(() => {
      get<MeResponse>("/auth/me")
        .then((r) => setExpiresAt(expiryOf(r)))
        .catch(() => {});
    }, 10 * 60_000);
    return () => clearInterval(id);
  }, [user?.id]);

  const login = async (username: string, password: string) => {
    const r = await post<{ user: User; expiresAt?: string }>("/auth/login", { username: username.trim(), password });
    setUser(r.user);
    setExpiresAt(expiryOf(r));
    return r.user;
  };
  const logout = async () => {
    // No "log in again" dialog while logging out.
    setReauth(null);
    // This phone should stop ringing for this person.
    await pushUnsubscribe().catch(() => {});
    await post("/auth/logout").catch(() => {});
    setUser(null);
  };
  const can = (p: Permission) => Boolean(user?.permissions.includes(p));

  return (
    <Ctx.Provider value={{ user, loading, login, logout, refresh, can, expiresAt, relogin }}>
      {children}
      {ask && user && (
        <ReloginDialog
          username={user.username}
          onDone={async (u) => {
            if (u) {
              if (u.id !== user.id) {
                // Someone else logged in on this screen: start clean so nothing of the last person's work is sent as theirs.
                location.reload();
                return;
              }
              setUser(u);
              get<MeResponse>("/auth/me")
                .then((r) => setExpiresAt(expiryOf(r)))
                .catch(() => setExpiresAt(null));
            } else {
              await post("/auth/logout").catch(() => {});
              setUser(null);
            }
            ask.resolve(Boolean(u));
            setAsk(null);
          }}
        />
      )}
    </Ctx.Provider>
  );
}

/** Shown over the page when the session ends mid-work. Whatever was on screen stays; the failed request is retried after login. */
function ReloginDialog({ username, onDone }: { username: string; onDone: (u: User | null) => void }) {
  const [name, setName] = useState(username);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open onClose={() => {}} title="Log in again" closable={false}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const r = await post<{ user: User }>("/auth/login", { username: name.trim(), password });
            onDone(r.user);
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="text-sm text-muted">Your login has ended. Your work on this screen is still here; log in to carry on.</p>
        <div className="mt-4 space-y-3">
          <Field label="Username">
            <input className="input" autoComplete="username" autoCapitalize="none" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field label="Password">
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
          </Field>
        </div>
        {error && (
          <p role="alert" className="mt-3 rounded-xl bg-ember-soft px-3 py-2.5 text-sm text-ember-deep">
            {error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => onDone(null)}>
            Log out instead
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !password}>
            {busy ? "Logging in…" : "Log in and continue"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** Login page that comes back to this page afterwards (?next=). */
export function loginPath(loc: { pathname: string; search: string } = location) {
  const next = loc.pathname + loc.search;
  return next === "/" || next.startsWith("/login") ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}

/** Where to go after logging in: only paths inside the portal. */
export function nextPath(search: string, fallback = "/") {
  const n = new URLSearchParams(search).get("next");
  return n && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : fallback;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
