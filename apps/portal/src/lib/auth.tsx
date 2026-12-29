import type { Permission } from "@dsp/shared";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { get, onAuthError, post, type User } from "./api";

type AuthState = {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  can: (p: Permission) => boolean;
};

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const r = await get<{ user: User }>("/auth/me");
      setUser(r.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const off = onAuthError((e) => {
      if (e.status === 401) setUser(null);
      if (e.code === "must_change_password") setUser((u) => (u ? { ...u, mustChangePassword: true } : u));
    });
    return () => {
      off();
    };
  }, [refresh]);

  const login = async (username: string, password: string) => {
    const r = await post<{ user: User }>("/auth/login", { username: username.trim(), password });
    setUser(r.user);
    return r.user;
  };
  const logout = async () => {
    await post("/auth/logout").catch(() => {});
    setUser(null);
  };
  const can = (p: Permission) => Boolean(user?.permissions.includes(p));

  return <Ctx.Provider value={{ user, loading, login, logout, refresh, can }}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
