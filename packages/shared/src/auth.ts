export const ROLES = ["admin", "doctor", "staff"] as const;
export type Role = (typeof ROLES)[number];

export const STAFF_TYPES = ["reception", "technician", "nurse", "lab", "physio", "pharmacy"] as const;
export type StaffType = (typeof STAFF_TYPES)[number];

export const PERMISSIONS = {
  "bookings.view": "See the appointment list",
  "bookings.manage": "Create, reschedule, cancel and update bookings",
  "frontdesk.manage": "Run the front desk: allocate staff, verify vitals, send patients to the doctor and departments",
  "patients.view": "See patient profiles and visit history",
  "patients.manage": "Register patients and edit contact details",
  "records.vitals": "Enter vitals",
  "records.upload": "Upload reports and photos",
  "records.clinical": "Write diagnosis, prescription and follow-up",
  "staff.manage": "Create and disable staff accounts",
  "settings.manage": "Edit services, fees, timings, slots and holidays",
  "settings.whatsapp": "Connect WhatsApp and edit message templates",
  "reports.view": "See daily and monthly reports",
  "pharmacy.manage": "Pharmacy: medicine stock, purchases, GST bills and stock reports",
  "audit.view": "See the audit log",
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

const STAFF_BASE: Permission[] = ["bookings.view", "patients.view"];

export const STAFF_TYPE_PRESETS: Record<StaffType, Permission[]> = {
  reception: [...STAFF_BASE, "bookings.manage", "frontdesk.manage", "patients.manage", "records.vitals", "records.upload"],
  technician: [...STAFF_BASE, "records.vitals", "records.upload"],
  physio: [...STAFF_BASE, "bookings.manage", "records.vitals", "records.upload"],
  pharmacy: [...STAFF_BASE, "records.upload", "pharmacy.manage"],
  lab: [...STAFF_BASE, "records.upload"],
  nurse: [...STAFF_BASE, "patients.manage", "records.vitals", "records.upload"],
};

/** Permissions a staff member can never receive, whatever an admin ticks. */
export const STAFF_FORBIDDEN: Permission[] = [
  "records.clinical",
  "staff.manage",
  "settings.manage",
  "settings.whatsapp",
  "audit.view",
];

/** Rights a doctor account can never receive (only the admin has them). */
export const DOCTOR_FORBIDDEN: Permission[] = ["settings.whatsapp", "audit.view"];
/** Every doctor can at least see their queue, open the patient file and write prescriptions. */
export const DOCTOR_MINIMUM: Permission[] = ["bookings.view", "patients.view", "records.clinical"];

export const DOCTOR_PRESETS = {
  /** Full clinical and management rights, as the clinic's own doctor had before. */
  consultant: ALL_PERMISSIONS.filter((p) => !DOCTOR_FORBIDDEN.includes(p) && p !== "pharmacy.manage"),
  /** A doctor who sees patients here but does not run the clinic. */
  visiting: ["bookings.view", "patients.view", "records.clinical", "records.vitals", "records.upload"] as Permission[],
} as const;
export type DoctorPreset = keyof typeof DOCTOR_PRESETS;

export const ROLE_PERMISSIONS: Record<Exclude<Role, "staff">, Permission[]> = {
  admin: ALL_PERMISSIONS,
  doctor: DOCTOR_PRESETS.consultant,
};

export function effectivePermissions(role: Role, stored: Permission[] | null | undefined): Permission[] {
  if (role === "admin") return ALL_PERMISSIONS;
  if (role === "doctor") return [...new Set([...DOCTOR_MINIMUM, ...(stored ?? [])])].filter((p) => ALL_PERMISSIONS.includes(p) && !DOCTOR_FORBIDDEN.includes(p));
  return (stored ?? []).filter((p) => ALL_PERMISSIONS.includes(p) && !STAFF_FORBIDDEN.includes(p));
}

/** Parts of the patient file an admin can hide from a doctor. Their own work is always visible. */
export const RECORD_SECTIONS = {
  contact: "Mobile number and address",
  vitals: "Vitals history",
  reports: "Reports, scans and uploaded files",
  history: "Other doctors' notes and prescriptions",
  tests: "Department tests and results",
  billing: "Bills and charges",
} as const;
export type RecordSection = keyof typeof RECORD_SECTIONS;
export type RecordAccess = { scope: "all" | "assigned"; hide: RecordSection[] };
export const FULL_ACCESS: RecordAccess = { scope: "all", hide: [] };

/** Admin can create any role; a doctor can create staff only. */
export function canCreateRole(creator: Role, target: Role): boolean {
  if (creator === "admin") return true;
  if (creator === "doctor") return target === "staff";
  return false;
}
