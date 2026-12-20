import type { Permission } from "@dsp/shared";
import type { ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import Shell from "./components/Shell";
import { Skeleton } from "./components/ui";
import { useAuth } from "./lib/auth";
import Bookings from "./pages/Bookings";
import ChangePassword from "./pages/ChangePassword";
import Login from "./pages/Login";
import PatientDetail from "./pages/PatientDetail";
import Patients from "./pages/Patients";
import Reports from "./pages/Reports";
import Settings from "./pages/Settings";
import Staff from "./pages/Staff";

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
  return <Shell>{children}</Shell>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/change-password" element={<ChangePassword />} />
      <Route path="/" element={<Guard perm="bookings.view"><Bookings /></Guard>} />
      <Route path="/patients" element={<Guard perm="patients.view"><Patients /></Guard>} />
      <Route path="/patients/:id" element={<Guard perm="patients.view"><PatientDetail /></Guard>} />
      <Route path="/staff" element={<Guard perm="staff.manage"><Staff /></Guard>} />
      <Route path="/settings" element={<Guard perm="settings.manage"><Settings /></Guard>} />
      <Route path="/reports" element={<Guard perm="reports.view"><Reports /></Guard>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
