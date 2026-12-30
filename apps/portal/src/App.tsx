import type { Permission } from "@dsp/shared";
import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import Shell from "./components/Shell";
import { Skeleton } from "./components/ui";
import { loginPath, useAuth } from "./lib/auth";
import { LiveProvider } from "./lib/live";
import { UpdatePrompt } from "./lib/pwa";
import ChangePassword from "./pages/ChangePassword";
import Login from "./pages/Login";
// Print pages open in a new tab and print straight away: keep them in the main bundle.
import Receipt from "./pages/Receipt";
import RxView from "./pages/RxView";
import PharmacyBill from "./pages/PharmacyBill";
import LabInvoicePage from "./pages/LabInvoice";
import BookingQr from "./pages/BookingQr";
import Labels from "./pages/Labels";

// Screens load when first opened, so the phone starts faster.
const Bookings = lazy(() => import("./pages/Bookings"));
const Desk = lazy(() => import("./pages/Desk"));
const Doctor = lazy(() => import("./pages/Doctor"));
const PatientDetail = lazy(() => import("./pages/PatientDetail"));
const Patients = lazy(() => import("./pages/Patients"));
const Reports = lazy(() => import("./pages/Reports"));
const Settings = lazy(() => import("./pages/Settings"));
const Staff = lazy(() => import("./pages/Staff"));
const Tasks = lazy(() => import("./pages/Tasks"));
const RxEdit = lazy(() => import("./pages/RxEdit"));
const RxWrite = lazy(() => import("./pages/RxEdit").then((m) => ({ default: m.RxWrite })));
const Pharmacy = lazy(() => import("./pages/Pharmacy"));
const Tv = lazy(() => import("./pages/Tv"));
// Phone side of "Phone as scanner": full screen, no menu.
const PhoneScan = lazy(() => import("./pages/PhoneScan"));

function PageLoading() {
  return (
    <div className="space-y-3" aria-busy="true">
      <Skeleton className="h-10 w-48" />
      <Skeleton className="h-64" />
    </div>
  );
}

function Guard({ perm, children }: { perm?: Permission; children: ReactNode }) {
  const { user, loading, can } = useAuth();
  const loc = useLocation();
  if (loading) {
    return (
      <div className="mx-auto max-w-5xl p-6">
        <PageLoading />
      </div>
    );
  }
  if (!user) return <Navigate to={loginPath(loc)} replace />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (perm && !can(perm)) return <Navigate to="/" replace />;
  return (
    <LiveProvider>
      <Shell>
        <Suspense fallback={<PageLoading />}>{children}</Suspense>
      </Shell>
    </LiveProvider>
  );
}

/** Each role lands on the screen they use all day. */
function Home() {
  const { user, can, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.isDoctor) return <Navigate to="/doctor" replace />;
  if (can("frontdesk.manage")) return <Navigate to="/desk" replace />;
  if (user.role === "admin") return <Navigate to="/desk" replace />;
  if (can("pharmacy.manage") && user.staffType === "pharmacy") return <Navigate to="/pharmacy" replace />;
  return <Navigate to="/tasks" replace />;
}

export default function App() {
  return (
    <>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/change-password" element={<ChangePassword />} />
        <Route
          path="/tv"
          element={
            <Suspense fallback={<div className="min-h-dvh bg-ink" />}>
              <Tv />
            </Suspense>
          }
        />
        <Route path="/receipt/:id" element={<Receipt />} />
        <Route path="/rx/:id" element={<RxView />} />
        <Route path="/rx/:id/edit" element={<Guard perm="records.clinical"><RxEdit /></Guard>} />
        <Route path="/visits/:id/rx" element={<Guard perm="records.clinical"><RxWrite /></Guard>} />
        <Route path="/pharmacy/bill/:id" element={<PharmacyBill />} />
        <Route path="/lab-invoice/:id" element={<LabInvoicePage />} />
        {/* Barcode stickers print page; checks login and pharmacy.manage itself. */}
        <Route path="/pharmacy/labels" element={<Labels />} />
        <Route path="/booking-qr" element={<BookingQr />} />
        <Route
          path="/scan"
          element={
            <Suspense fallback={<div className="min-h-dvh bg-paper" />}>
              <PhoneScan />
            </Suspense>
          }
        />
        <Route path="/pharmacy" element={<Guard perm="pharmacy.manage"><Pharmacy /></Guard>} />
        <Route path="/" element={<Home />} />
        <Route path="/doctor" element={<Guard perm="records.clinical"><Doctor /></Guard>} />
        <Route path="/desk" element={<Guard perm="frontdesk.manage"><Desk /></Guard>} />
        <Route path="/tasks" element={<Guard><Tasks /></Guard>} />
        <Route path="/bookings" element={<Guard perm="bookings.view"><Bookings /></Guard>} />
        <Route path="/patients" element={<Guard perm="patients.view"><Patients /></Guard>} />
        <Route path="/patients/:id" element={<Guard perm="patients.view"><PatientDetail /></Guard>} />
        <Route path="/staff" element={<Guard perm="staff.manage"><Staff /></Guard>} />
        <Route path="/settings" element={<Guard perm="settings.manage"><Settings /></Guard>} />
        <Route path="/reports" element={<Guard perm="reports.view"><Reports /></Guard>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <UpdatePrompt />
    </>
  );
}
