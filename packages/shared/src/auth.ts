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
  "audit.view": "See the audit log",
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

const STAFF_BASE: Permission[] = ["bookings.view", "patients.view"];

export const STAFF_TYPE_PRESETS: Record<StaffType, Permission[]> = {
  reception: [...STAFF_BASE, "bookings.manage", "frontdesk.manage", "patients.manage", "records.vitals", "records.upload"],
  technician: [...STAFF_BASE, "records.vitals", "records.upload"],
  physio: [...STAFF_BASE, "bookings.manage", "records.vitals", "records.upload"],
  pharmacy: [...STAFF_BASE, "records.upload"],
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

export const ROLE_PERMISSIONS: Record<Exclude<Role, "staff">, Permission[]> = {
  admin: ALL_PERMISSIONS,
  doctor: ALL_PERMISSIONS.filter((p) => p !== "settings.whatsapp" && p !== "audit.view"),
};

export function effectivePermissions(role: Role, staffPermissions: Permission[] | null | undefined): Permission[] {
  if (role === "admin" || role === "doctor") return ROLE_PERMISSIONS[role];
  return (staffPermissions ?? []).filter((p) => ALL_PERMISSIONS.includes(p) && !STAFF_FORBIDDEN.includes(p));
}

/** Admin can create any role; a doctor can create staff only. */
export function canCreateRole(creator: Role, target: Role): boolean {
  if (creator === "admin") return true;
  if (creator === "doctor") return target === "staff";
  return false;
}
