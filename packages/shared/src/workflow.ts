/**
 * In-clinic patient journey, from arrival to checkout.
 *
 *  arrived ──allocate──▶ vitals ──staff done──▶ vitals_done ──reception verify──▶ ready
 *     ready ──send to doctor──▶ with_doctor ──doctor finish──▶ tests | pharmacy | checkout
 *     tests ──all tests done──▶ review (back to doctor) | pharmacy | checkout
 *     pharmacy ──receipt uploaded──▶ checkout ──complete──▶ done
 */
export const STAGES = ["arrived", "vitals", "vitals_done", "ready", "with_doctor", "tests", "review", "pharmacy", "checkout", "done"] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, { en: string; hi: string }> = {
  arrived: { en: "Arrived", hi: "पहुँच गए" },
  vitals: { en: "Vitals in progress", hi: "वाइटल्स चल रहे हैं" },
  vitals_done: { en: "Verify vitals", hi: "जाँचें" },
  ready: { en: "Ready for doctor", hi: "डॉक्टर के लिए तैयार" },
  with_doctor: { en: "With doctor", hi: "डॉक्टर के पास" },
  tests: { en: "In tests", hi: "जाँच में" },
  review: { en: "Back to doctor", hi: "रिपोर्ट दिखाने" },
  pharmacy: { en: "Pharmacy", hi: "फ़ार्मेसी" },
  checkout: { en: "Checkout", hi: "बाहर निकलना" },
  done: { en: "Done", hi: "पूरा" },
};

export const DEPARTMENTS = {
  triage: { en: "Vitals & reports", hi: "वाइटल्स और रिपोर्ट" },
  xray: { en: "X-ray", hi: "एक्स-रे" },
  ct: { en: "CT scan", hi: "सीटी स्कैन" },
  mri: { en: "MRI", hi: "एमआरआई" },
  usg: { en: "Ultrasound", hi: "अल्ट्रासाउंड" },
  neuro: { en: "NCV / EMG / EEG", hi: "NCV / EMG / EEG" },
  pathology: { en: "Lab (Lotus Diagnostic)", hi: "लैब (लोटस डायग्नोस्टिक)" },
  physio: { en: "Physiotherapy", hi: "फ़िज़ियोथेरेपी" },
  daycare: { en: "Day-care / Injection", hi: "डे-केयर" },
  pharmacy: { en: "Pharmacy", hi: "फ़ार्मेसी" },
  reception: { en: "Reception", hi: "रिसेप्शन" },
  consult: { en: "Doctor consult", hi: "डॉक्टर परामर्श" },
} as const;
export type Department = keyof typeof DEPARTMENTS;
export const DEPARTMENT_KEYS = Object.keys(DEPARTMENTS) as Department[];

/** Departments a doctor can send a patient to after the consultation. */
export const ORDERABLE: Department[] = ["xray", "ct", "mri", "usg", "neuro", "pathology", "physio", "daycare", "pharmacy"];

/** Departments whose tests are billed by Lotus Diagnostic (the clinic's lab and imaging). */
export const LAB_DEPARTMENTS: Department[] = ["pathology", "xray", "ct", "mri", "usg", "neuro"];

/** Default departments for each staff job. Admins can change them per person. */
export const STAFF_TYPE_DEPARTMENTS: Record<string, Department[]> = {
  reception: ["reception"],
  technician: ["triage", "xray", "ct", "mri", "usg", "neuro"],
  nurse: ["triage", "daycare"],
  physio: ["physio"],
  pharmacy: ["pharmacy"],
  lab: ["pathology"],
};

// awaiting_report: sample taken / scan done, the report comes later. Finished for the visit (patient can leave).
export const TASK_STATUSES = ["waiting", "pending", "in_progress", "awaiting_report", "done", "verified", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const OPEN_TASK: TaskStatus[] = ["waiting", "pending", "in_progress"];
/** Work that is finished as far as the visit is concerned (and billable). */
export const FINISHED_TASK: TaskStatus[] = ["done", "verified", "awaiting_report"];

export const BUZZ_PRESETS = [
  { key: "come", en: "Please come to the cabin", hi: "केबिन में आइए" },
  { key: "next", en: "Send the next patient", hi: "अगला मरीज़ भेजिए" },
  { key: "help", en: "Need help with the patient", hi: "मरीज़ के साथ मदद चाहिए" },
  { key: "file", en: "Bring the patient's file", hi: "मरीज़ की फ़ाइल लाइए" },
] as const;
