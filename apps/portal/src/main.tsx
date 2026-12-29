import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import App from "./App";
import { ErrorBoundary, reportError } from "./components/ErrorBoundary";
import { DialogProvider, ToastProvider } from "./components/ui";
import { AuthProvider } from "./lib/auth";
import { startPwa } from "./lib/pwa";
import "./styles.css";

startPwa();
// Errors outside React rendering (event handlers, timers) are reported too.
addEventListener("error", (e) => e.error && reportError(e.error));
addEventListener("unhandledrejection", (e) => {
  // API errors are shown to the user already; report only real bugs.
  if (e.reason instanceof Error && e.reason.name !== "Error") reportError(e.reason);
});
// The app loaded fine: allow one automatic reload again if a later deploy breaks old chunks.
setTimeout(() => sessionStorage.removeItem("dsp.chunkReload"), 10_000);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <ToastProvider>
          <DialogProvider>
            <AuthProvider>
              <App />
            </AuthProvider>
          </DialogProvider>
        </ToastProvider>
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
