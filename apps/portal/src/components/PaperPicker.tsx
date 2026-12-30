/**
 * Paper for printed bills (A5 sheet or 80/58 mm thermal roll), remembered on
 * this device. The pharmacy bill, the clinic receipt and the Lotus bill all
 * use the same choice, since they come out of the same printer.
 */
import { INVOICE_PAPERS, type InvoicePaper } from "@dsp/ui";
import { useState } from "react";

const PAPER_KEY = "dsp.paper";
const saved = (): InvoicePaper => {
  const v = localStorage.getItem(PAPER_KEY);
  return v === "80mm" || v === "58mm" ? v : "a5";
};

export function usePaper() {
  const [paper, setPaper] = useState<InvoicePaper>(saved);
  const set = (p: InvoicePaper) => {
    setPaper(p);
    localStorage.setItem(PAPER_KEY, p);
  };
  return [paper, set] as const;
}

export function PaperPicker({ paper, onChange, className = "" }: { paper: InvoicePaper; onChange: (p: InvoicePaper) => void; className?: string }) {
  return (
    <label className={`flex items-center gap-2 text-sm text-muted ${className}`}>
      Paper
      <select className="input !min-h-10 !w-auto" value={paper} onChange={(e) => onChange(e.target.value as InvoicePaper)}>
        {INVOICE_PAPERS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Shown instead of an endless skeleton when a print page can't load. */
export function PrintError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-paper-2 p-6">
      <div role="alert" className="card max-w-md p-6 text-center">
        <p className="font-semibold">Couldn't open this page</p>
        <p className="mt-2 text-sm text-muted">{message}</p>
        <div className="mt-4 flex justify-center gap-2">
          {onRetry && (
            <button type="button" className="btn btn-primary" onClick={onRetry}>
              Try again
            </button>
          )}
          <a className="btn btn-ghost" href="/">
            Home
          </a>
        </div>
      </div>
    </div>
  );
}
