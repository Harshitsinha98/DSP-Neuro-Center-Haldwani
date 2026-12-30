/**
 * Correct a signed prescription later, including another doctor's (doctors
 * and the admin only). The prescription keeps its doctor and number; the
 * page shows who amended it.
 */
import type { RxDoc } from "@dsp/ui";
import { ArrowLeft } from "@phosphor-icons/react";
import { useNavigate, useParams } from "react-router";
import { RxEditor, useRxEditor } from "../components/RxEditor";
import { Empty, Skeleton, useAsync, useToast } from "../components/ui";
import { get } from "../lib/api";
import { useAuth } from "../lib/auth";

export default function RxEdit() {
  const { id = "" } = useParams();
  const { user } = useAuth();
  const rx = useAsync(() => get<{ rx: RxDoc & { appointmentId: string; doctorId: string } }>(`/prescriptions/${id}`), [id]);
  if (user && !["admin", "doctor"].includes(user.role)) return <Empty title="Only doctors and the admin can edit prescriptions" />;
  if (rx.error) return <Empty title="Prescription not found">{rx.error}</Empty>;
  if (!rx.data) return <Skeleton className="h-[40rem]" />;
  return <Editor apptId={rx.data.rx.appointmentId} rxId={id} doc={rx.data.rx} />;
}

function Editor({ apptId, rxId, doc }: { apptId: string; rxId: string; doc: RxDoc & { doctorId: string } }) {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const ed = useRxEditor(apptId, rxId);
  const other = doc.doctorId !== user?.id;
  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => (history.length > 1 ? history.back() : navigate("/"))}>
          <ArrowLeft size={15} /> Back
        </button>
        <p className="text-sm text-muted">
          Editing {doc.number ?? "draft"} · {doc.patient.name}
          {other && <span className="chip ml-2 bg-amber-soft text-amber">{doc.doctorName}'s prescription · your name is recorded as the editor</span>}
        </p>
      </div>
      <RxEditor ed={ed} toast={toast} onSigned={() => toast("Updated prescription signed")} />
    </div>
  );
}

/** A new prescription for any visit of the patient (from the patient file). The admin writes it for a chosen doctor. */
export function RxWrite() {
  const { id = "" } = useParams();
  const as = new URLSearchParams(location.search).get("as") ?? undefined;
  const toast = useToast();
  const navigate = useNavigate();
  const ed = useRxEditor(id, undefined, as);
  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => (history.length > 1 ? history.back() : navigate("/"))}>
          <ArrowLeft size={15} /> Back
        </button>
        <p className="text-sm text-muted">
          New prescription{ed.doc ? ` · ${ed.doc.patient.name} · ${ed.doc.doctorName}` : ""}
        </p>
      </div>
      <RxEditor ed={ed} toast={toast} onSigned={() => toast("Prescription signed and added to the patient's file")} />
    </div>
  );
}
