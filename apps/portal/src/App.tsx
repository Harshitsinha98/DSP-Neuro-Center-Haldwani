import type { Permission } from "@dsp/shared";
import type { ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import Shell from "./components/Shell";
import { Skeleton } from "./components/ui";
import { useAuth } from "./lib/auth";
import { LiveProvider } from "./lib/live";
import Bookings from "./pages/Bookings";
import ChangePassword from "./pages/ChangePassword";
import Desk from "./pages/Desk";
import Doctor from "./pages/Doctor";
import Login from "./pages/Login";
import PatientDetail from "./pages/PatientDetail";
import Patients from "./pages/Patients";
import Reports from "./pages/Reports";
import Settings from "./pages/Settings";
import Staff from "./pages/Staff";
import Tasks from "./pages/Tasks";
import Receipt from "./pages/Receipt";
import RxView from "./pages/RxView";
import RxEdit, { RxWrite } from "./pages/RxEdit";
import Pharmacy from "./pages/Pharmacy";
import PharmacyBill from "./pages/PharmacyBill";
import LabInvoicePage from "./pages/LabInvoice";
import Tv from "./pages/Tv";

function Guard({ perm, children }: { perm?: Permission; children: ReactNode }) {
  const { user, loading, can } = useAuth();
  const loc = useLocation();
  if (loading) {
    return (
      <div className="mx-auto max-w-5xl space-y-3 p-6">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (perm && !can(perm)) return <Navigate to="/" replace />;
  return (
    <LiveProvider>
      <Shell>{children}</Shell>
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
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/change-password" element={<ChangePassword />} />
      <Route path="/tv" element={<Tv />} />
      <Route path="/receipt/:id" element={<Receipt />} />
      <Route path="/rx/:id" element={<RxView />} />
      <Route path="/rx/:id/edit" element={<Guard perm="records.clinical"><RxEdit /></Guard>} />
      <Route path="/visits/:id/rx" element={<Guard perm="records.clinical"><RxWrite /></Guard>} />
      <Route path="/pharmacy/bill/:id" element={<PharmacyBill />} />
      <Route path="/lab-invoice/:id" element={<LabInvoicePage />} />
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
  );
}
