import type { Department, Stage } from "@dsp/shared";
import type { Appointment } from "./api";

export type Task = {
  id: string;
  appointment_id: string;
  patient_id: string;
  kind: "vitals" | "test" | "pharmacy" | "note" | "consult";
  department: Department;
  title: string;
  instructions: string | null;
  assigned_to: string | null;
  assigned_name?: string | null;
  done_name?: string | null;
  status: "waiting" | "pending" | "in_progress" | "done" | "verified" | "cancelled";
  result_note: string | null;
  amount: number | null;
  created_at: string;
  started_at: string | null;
  done_at: string | null;
  verified_at: string | null;
};

export type Visit = Appointment & { stage: Stage | null; stage_at: string | null; return_to_doctor: number; sent_to_doctor_at: string | null; paid_online?: number; rx_id?: string | null; rx_ids?: string | null; rx_drafts?: number; rx_unsent?: number; rx_wa_status?: string | null; rx_wa_error?: string | null; tasks: Task[] };
export type TeamMember = { id: string; name: string; role: string; staffType: string | null; departments: Department[] };

export const OPEN = ["waiting", "pending", "in_progress"];

/** "4 min", "1 h 5 min" since an ISO timestamp. */
export function since(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return "";
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export const TASK_TONE: Record<Task["status"], string> = {
  waiting: "bg-paper-2 text-faint",
  pending: "bg-amber-soft text-amber",
  in_progress: "bg-sky-soft text-sky",
  done: "bg-sage-soft text-sage",
  verified: "bg-sage-soft text-sage",
  cancelled: "bg-paper-2 text-faint line-through",
};
