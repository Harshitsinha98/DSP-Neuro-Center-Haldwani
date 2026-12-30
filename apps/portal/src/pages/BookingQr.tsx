/**
 * Printable "Scan to book" standee, like the payment QR standees at shops:
 * the clinic's brand, one big QR that opens online booking, three steps and
 * the phone number. A4 / A5 / A6 table tent / 10 cm sticker. ?print=1 prints.
 */
import { Printer } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Navigate } from "react-router";
import { BrandQr } from "../components/BrandQr";
import { Skeleton, useAsync } from "../components/ui";
import { get } from "../lib/api";
import { useAuth } from "../lib/auth";

type Clinic = { nameEn: string; nameHi: string; addressEn: string; addressHi: string; appointmentPhone: string; whatsappPhone?: string };
type Paper = "a4" | "a5" | "a6" | "sticker";
const PAPERS: { key: Paper; label: string; w: number; h: number }[] = [
  { key: "a4", label: "A4 standee (21 × 29.7 cm)", w: 210, h: 297 },
  { key: "a5", label: "A5 (14.8 × 21 cm)", w: 148, h: 210 },
  { key: "a6", label: "A6 table card (10.5 × 14.8 cm)", w: 105, h: 148 },
  { key: "sticker", label: "Sticker 10 × 10 cm (QR only)", w: 100, h: 100 },
];
const KEY = "dsp.bookingQrPaper";

const phone = (n: string) => {
  const d = String(n).replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
  return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : d;
};

/** DSP mark, white on the dark band. */
function Mark({ size }: { size: string }) {
  return (
    <svg viewBox="0 0 34 34" style={{ width: size, height: size }} aria-hidden="true" className="shrink-0">
      <circle cx="17" cy="17" r="16" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M17 6.5v21M12 10.5c3 1.8 7 1.8 10 0M11 16c3.6 2 8.4 2 12 0M12 21.5c3 1.8 7 1.8 10 0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="17" cy="6.5" r="2.6" fill="#d6431c" />
    </svg>
  );
}

function Standee({ clinic, url, doctor, paper }: { clinic: Clinic; url: string; doctor: { name: string; speciality: string; specialityHi: string } | null; paper: (typeof PAPERS)[number] }) {
  // Everything is sized in mm relative to the paper width, so A4, A5 and A6 look the same.
  const u = (mm: number) => `${(mm * paper.w) / 210}mm`;
  if (paper.key === "sticker") {
    return (
      <article className="booking-qr flex flex-col items-center justify-between bg-white text-[#15171c]" style={{ width: "100mm", height: "100mm", padding: "5mm" }}>
        <p className="flex items-center gap-[2mm] font-bold" style={{ fontSize: "4.6mm" }}>
          <Mark size="6mm" /> DSP Neuro Center
        </p>
        <BrandQr value={url} className="aspect-square" title="Scan to book" />
        <p className="rounded-full bg-[#d6431c] px-[4mm] py-[1mm] font-bold text-white" style={{ fontSize: "4mm", fontFamily: '"Mukta", sans-serif' }}>
          स्कैन करें · टोकन बुक करें
        </p>
      </article>
    );
  }
  const steps = [
    ["1", "कैमरा से स्कैन करें", "Scan with your phone camera"],
    ["2", "दिन और समय चुनें", "Pick a day and time"],
    ["3", "टोकन नंबर पाएँ", "Get your token number"],
  ];
  return (
    <article className="booking-qr relative flex flex-col overflow-hidden bg-[#f7f4ee] text-[#15171c]" style={{ width: `${paper.w}mm`, height: `${paper.h}mm` }}>
      {/* Brand band */}
      <header className="relative bg-[#15171c] text-white" style={{ padding: `${u(13)} ${u(14)} ${u(16)}` }}>
        <div className="flex items-center" style={{ gap: u(5) }}>
          <Mark size={u(17)} />
          <div className="leading-none">
            <p className="font-semibold tracking-tight" style={{ fontSize: u(11), fontFamily: '"Fraunces Variable", Georgia, serif' }}>
              {clinic.nameEn || "DSP Neuro Center"}
            </p>
            <p className="text-white/65" style={{ fontSize: u(4.6), marginTop: u(2), fontFamily: '"Mukta", sans-serif' }}>
              हल्द्वानी · दिमाग़, रीढ़ और नसों का इलाज
            </p>
          </div>
        </div>
        <svg className="absolute inset-x-0 w-full" viewBox="0 0 210 12" preserveAspectRatio="none" style={{ height: u(10), bottom: "-0.4mm" }} aria-hidden="true">
          <path d="M0 12 L0 5 C 50 13, 120 -2, 210 6 L210 12 Z" fill="#f7f4ee" />
        </svg>
      </header>

      <div className="flex flex-1 flex-col items-center" style={{ padding: `${u(4)} ${u(16)} 0` }}>
        <p className="text-center font-bold leading-tight" style={{ fontSize: u(15), fontFamily: '"Mukta", sans-serif' }}>
          स्कैन करें, <span className="text-[#d6431c]">टोकन बुक करें</span>
        </p>
        <p className="text-center text-[#5b6478]" style={{ fontSize: u(6), marginTop: u(1) }}>
          Scan to book your OPD token
        </p>

        {/* QR card */}
        <div className="relative bg-white shadow-[0_0_0_0.35mm_rgba(21,23,28,0.12)]" style={{ marginTop: u(8), padding: u(7), borderRadius: u(9), width: u(128) }}>
          {/* Ember corner brackets around the QR, like a scan frame. */}
          {(["tl", "tr", "bl", "br"] as const).map((k) => (
            <span
              key={k}
              aria-hidden="true"
              className="absolute border-[#d6431c]"
              style={{
                width: u(20),
                height: u(20),
                borderStyle: "solid",
                borderWidth: 0,
                [k[0] === "t" ? "top" : "bottom"]: u(-2.6),
                [k[1] === "l" ? "left" : "right"]: u(-2.6),
                [k[0] === "t" ? "borderTopWidth" : "borderBottomWidth"]: u(2.2),
                [k[1] === "l" ? "borderLeftWidth" : "borderRightWidth"]: u(2.2),
                [`border${k[0] === "t" ? "Top" : "Bottom"}${k[1] === "l" ? "Left" : "Right"}Radius`]: u(10),
              }}
            />
          ))}
          <BrandQr value={url} className="aspect-square" title="Scan to book" />
        </div>
        <p className="rounded-full bg-[#15171c] font-semibold text-white" style={{ marginTop: u(-4.5), padding: `${u(1.6)} ${u(6)}`, fontSize: u(4.6), zIndex: 1, fontFamily: '"Mukta", sans-serif' }}>
          कोई ऐप नहीं चाहिए · No app needed
        </p>

        {/* Steps */}
        <ol className="grid w-full grid-cols-3" style={{ marginTop: u(10), gap: u(4) }}>
          {steps.map(([n, hi, en]) => (
            <li key={n} className="flex flex-col items-center text-center">
              <span className="grid place-items-center rounded-full bg-[#fbe6dc] font-bold text-[#b5360f]" style={{ width: u(11), height: u(11), fontSize: u(5.5) }}>
                {n}
              </span>
              <span className="font-semibold leading-tight" style={{ fontSize: u(4.6), marginTop: u(2.4), fontFamily: '"Mukta", sans-serif' }}>
                {hi}
              </span>
              <span className="leading-tight text-[#5b6478]" style={{ fontSize: u(3.5), marginTop: u(0.8) }}>
                {en}
              </span>
            </li>
          ))}
        </ol>
      </div>

      {/* Footer */}
      <footer className="flex items-end justify-between bg-[#d6431c] text-white" style={{ padding: `${u(7)} ${u(14)}`, gap: u(6) }}>
        <div className="min-w-0 leading-tight">
          {doctor && (
            <p className="font-semibold" style={{ fontSize: u(5.2) }}>
              {doctor.name}
            </p>
          )}
          {doctor && (
            <p className="text-white/80" style={{ fontSize: u(3.8), fontFamily: '"Mukta", sans-serif' }}>
              {doctor.specialityHi || doctor.speciality}
            </p>
          )}
          <p className="text-white/80" style={{ fontSize: u(3.4), marginTop: u(1.4), fontFamily: '"Mukta", sans-serif' }}>
            {clinic.addressHi || clinic.addressEn}
          </p>
        </div>
        <div className="shrink-0 text-right leading-tight">
          <p className="text-white/80" style={{ fontSize: u(3.6), fontFamily: '"Mukta", sans-serif' }}>
            फ़ोन से बुकिंग
          </p>
          <p className="font-bold tabular-nums" style={{ fontSize: u(7.5) }}>
            {phone(clinic.appointmentPhone)}
          </p>
        </div>
      </footer>
    </article>
  );
}

export default function BookingQr() {
  const { user, loading } = useAuth();
  const s = useAsync(() => (user ? get<{ clinic: Clinic; siteUrl?: string }>("/settings") : Promise.resolve(null)), [user?.id]);
  const docs = useAsync(() => (user ? get<{ doctors: { name: string; speciality: string; specialityHi: string; isPrimary: boolean }[] }>("/doctors") : Promise.resolve(null)), [user?.id]);
  const [paper, setPaper] = useState<Paper>(() => (localStorage.getItem(KEY) as Paper) || "a4");
  useEffect(() => localStorage.setItem(KEY, paper), [paper]);
  useEffect(() => {
    if (s.data && new URLSearchParams(location.search).get("print")) setTimeout(() => print(), 600);
  }, [s.data]);
  if (!loading && !user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (s.error) return <p className="m-6 rounded-2xl bg-card p-6 ring-1 ring-rule">{s.error}</p>;
  if (!s.data) return <Skeleton className="m-6 h-96" />;
  const site = (s.data.siteUrl || location.origin.replace("portal", "website")).replace(/\/$/, "");
  // Opens the booking page with the consultation already chosen.
  const url = `${site}/book?service=consultation`;
  const p = PAPERS.find((x) => x.key === paper)!;
  const primary = docs.data?.doctors.find((d) => d.isPrimary) ?? docs.data?.doctors[0] ?? null;
  return (
    <div className="min-h-dvh bg-paper-2 px-3 py-6 print:bg-white print:p-0">
      <style>{`@page { size: ${p.w}mm ${p.h}mm; margin: 0 }
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden; }
  .booking-qr, .booking-qr * { visibility: visible; }
  .booking-qr { position: absolute; left: 0; top: 0; box-shadow: none !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .no-print { display: none !important; }
}`}</style>
      <div className="no-print mx-auto mb-5 flex max-w-3xl flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="display text-2xl">Booking QR poster</h1>
          <p className="text-sm text-muted">
            Patients scan it with any phone camera and the booking page opens: <span className="num break-all">{url}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select className="input !min-h-10 !w-auto" value={paper} onChange={(e) => setPaper(e.target.value as Paper)} aria-label="Paper size">
            {PAPERS.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn-primary" onClick={() => print()}>
            <Printer size={18} /> Print
          </button>
        </div>
        <p className="w-full text-xs text-faint">Print in colour with “Background graphics” on and Scale 100 %. Stick it at reception, on the door and on the waiting-room wall, or share the printed photo on WhatsApp groups.</p>
      </div>
      <div className="flex justify-center">
        <div className="shadow-[0_30px_80px_-40px_rgba(0,0,0,0.55)]">
          <Standee clinic={s.data.clinic} url={url} doctor={primary} paper={p} />
        </div>
      </div>
    </div>
  );
}
