/**
 * Last line of defence: a crash in any screen shows "Something went wrong —
 * Reload" instead of a blank page, and tells the API (logged with the user,
 * page and stack) so it can be fixed.
 */
import { Component, type ErrorInfo, type ReactNode } from "react";

let sent = 0;
/** Fire-and-forget report; plain fetch so a 401 never opens the login dialog. */
export function reportError(error: unknown, component?: string) {
  if (sent++ > 5) return; // a crash loop shouldn't flood the API
  const e = error instanceof Error ? error : new Error(String(error));
  fetch("/api/client-errors", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Requested-With": "dsp-portal" },
    body: JSON.stringify({ message: `${e.name}: ${e.message}`.slice(0, 2000), stack: e.stack?.slice(0, 8000), url: location.pathname + location.search, component: component?.slice(0, 4000) }),
    keepalive: true,
  }).catch(() => {});
}

/** After a new version is deployed, old screens can't load their code: a reload fixes it. */
const isStaleChunk = (e: Error) => /dynamically imported module|Importing a module script failed|Failed to fetch dynamically|error loading dynamically/i.test(e.message);

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (isStaleChunk(error) && !sessionStorage.getItem("dsp.chunkReload")) {
      sessionStorage.setItem("dsp.chunkReload", "1");
      location.reload();
      return;
    }
    reportError(error, info.componentStack ?? undefined);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="grid min-h-dvh place-items-center bg-paper p-6">
        <div className="card max-w-md p-6 text-center">
          <img src="/icon.svg" alt="" className="mx-auto size-11 rounded-xl" />
          <h1 className="mt-4 text-xl font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted">This screen hit an error. It has been reported. Reload to carry on; saved work is safe.</p>
          <p className="mt-1 text-sm text-muted">कुछ गड़बड़ हुई। दोबारा लोड करें।</p>
          <div className="mt-5 flex justify-center gap-2">
            <button type="button" className="btn btn-primary" onClick={() => location.reload()}>
              Reload
            </button>
            <a className="btn btn-ghost" href="/">
              Home
            </a>
          </div>
          <p className="mt-4 text-xs break-words text-faint">{error.message}</p>
        </div>
      </div>
    );
  }
}
