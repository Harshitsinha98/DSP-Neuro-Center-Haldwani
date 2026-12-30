import { MadeBy, PoweredByInfiskies } from "@dsp/ui";
import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { Field } from "../components/ui";
import { nextPath, useAuth } from "../lib/auth";

export default function Login() {
  const { user, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Back to the page that sent them here (e.g. a print link), else their home screen.
  const next = nextPath(loc.search, (loc.state as { from?: string })?.from ?? "/");
  if (user) return <Navigate to={user.mustChangePassword ? "/change-password" : next} replace />;

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-ink lg:block">
        <img src="/login.webp" alt="" className="absolute inset-0 h-full w-full object-cover opacity-55" />
        <div className="absolute inset-x-0 bottom-0 p-12 text-paper">
          <p className="text-sm text-paper/60">DSP Neuro Center · Haldwani</p>
          <p className="mt-3 max-w-md text-3xl leading-tight font-semibold">Bookings, patient records and reminders in one place.</p>
        </div>
      </div>
      <div className="flex items-center justify-center p-6">
        <form
          className="w-full max-w-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              const u = await login(username, password);
              nav(u.mustChangePassword ? "/change-password" : next, { replace: true });
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <img src="/icon.svg" alt="" className="size-11 rounded-xl" />
          <PoweredByInfiskies className="mt-2" />
          <h1 className="mt-6 text-3xl font-semibold tracking-tight">Staff login</h1>
          <p className="mt-2 text-muted">Use the username and password your admin gave you.</p>
          <div className="mt-8 space-y-4">
            <Field label="Username">
              <input className="input" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required />
            </Field>
            <Field label="Password">
              <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </Field>
          </div>
          {error && <p role="alert" className="mt-4 rounded-xl bg-ember-soft px-3 py-2.5 text-sm text-ember-deep">{error}</p>}
          <button type="submit" className="btn btn-primary mt-6 w-full" disabled={busy}>
            {busy ? "Logging in…" : "Log in"}
          </button>
          <p className="mt-6 text-xs text-faint">Forgot your password? Ask the admin or doctor to reset it.</p>
          <MadeBy className="mt-10 text-xs text-faint" />
        </form>
      </div>
    </div>
  );
}
