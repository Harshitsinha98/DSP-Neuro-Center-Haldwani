import { useEffect, useState } from "react";
import { getConfig } from "../../lib/api";

/** Shows the fee only when staff have turned fees on in the portal (global switch + per service). */
export default function ServiceFee({ slug, label }: { slug: string; label: string }) {
  const [fee, setFee] = useState<number | null>(null);
  useEffect(() => {
    getConfig()
      .then((c) => setFee(c.services.find((s) => s.slug === slug)?.fee ?? null))
      .catch(() => {});
  }, [slug]);
  if (fee == null) return null;
  return (
    <span className="inline-flex items-center gap-2 rounded-full bg-paper-2 px-4 py-2 text-sm">
      <span className="text-muted">{label}</span>
      <span className="num font-semibold">₹{fee.toLocaleString("en-IN")}</span>
    </span>
  );
}
