import { useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { Field } from "../components/ui";
import { post } from "../lib/api";
import { useAuth } from "../lib/auth";

export default function ChangePassword() {
  const { user, loading, refresh } = useAuth();
  const nav = useNavigate();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!loading && !user) return <Navigate to="/login" replace />;

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <form
        className="w-full max-w-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          if (next !== again) return setError("The two new passwords do not match");
          setBusy(true);
          setError(null);
          try {
            await post("/auth/password", { current, next });
            await refresh();
            nav("/", { replace: true });
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1 className="text-3xl font-semibold tracking-tight">Set your password</h1>
        <p className="mt-2 text-muted">{user?.mustChangePassword ? "You are using a temporary password. Choose your own to continue." : "Change your password."}</p>
        <div className="mt-8 space-y-4">
          <Field label="Current or temporary password">
            <input className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </Field>
          <Field label="New password" hint="At least 8 characters, with letters and numbers">
            <input className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} />
          </Field>
          <Field label="New password again">
            <input className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
          </Field>
        </div>
        {error && <p role="alert" className="mt-4 rounded-xl bg-ember-soft px-3 py-2.5 text-sm text-ember-deep">{error}</p>}
        <button type="submit" className="btn btn-primary mt-6 w-full" disabled={busy}>
          {busy ? "Saving…" : "Save password"}
        </button>
      </form>
    </div>
  );
}
