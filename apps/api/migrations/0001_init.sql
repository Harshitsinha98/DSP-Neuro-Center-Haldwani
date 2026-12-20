-- DSP Neuro Center: initial schema (Cloudflare D1 / SQLite)
-- Dates are IST calendar dates (YYYY-MM-DD), clock times are IST "HH:MM".
-- Timestamps (created_at etc.) are UTC ISO-8601 strings.

PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  phone         TEXT NOT NULL UNIQUE,        -- 91XXXXXXXXXX, used as login id
  email         TEXT,
  password_hash TEXT NOT NULL,               -- pbkdf2$iterations$salt$hash
  role          TEXT NOT NULL CHECK (role IN ('admin','doctor','staff')),
  staff_type    TEXT,
  permissions   TEXT NOT NULL DEFAULT '[]',  -- JSON array, used for staff only
  active        INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,              -- SHA-256 of the cookie token
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  user_agent  TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE login_attempts (
  key         TEXT PRIMARY KEY,              -- "phone:<n>" or "ip:<addr>"
  count       INTEGER NOT NULL,
  window_start TEXT NOT NULL
);

CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,                 -- JSON
  updated_by  TEXT,
  updated_at  TEXT NOT NULL
);

CREATE TABLE services (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  code            TEXT NOT NULL,             -- short token prefix, e.g. OPD, XR
  category        TEXT NOT NULL,
  name_en         TEXT NOT NULL,
  name_hi         TEXT NOT NULL,
  summary_en      TEXT NOT NULL DEFAULT '',
  summary_hi      TEXT NOT NULL DEFAULT '',
  prep_en         TEXT NOT NULL DEFAULT '',
  prep_hi         TEXT NOT NULL DEFAULT '',
  duration_min    INTEGER NOT NULL DEFAULT 15,
  fee             INTEGER,                   -- rupees; NULL = not set
  show_fee        INTEGER NOT NULL DEFAULT 0,
  bookable_online INTEGER NOT NULL DEFAULT 1,
  slot_minutes    INTEGER,                   -- NULL = clinic default
  patients_per_slot INTEGER,                 -- NULL = clinic default
  active          INTEGER NOT NULL DEFAULT 1,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  updated_at      TEXT NOT NULL
);

CREATE TABLE closures (
  date        TEXT PRIMARY KEY,
  reason      TEXT NOT NULL,
  created_by  TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE patients (
  id          TEXT PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,          -- DSP-26-00001
  name        TEXT NOT NULL,
  phone       TEXT NOT NULL,
  age         INTEGER,
  gender      TEXT,
  address     TEXT,
  notes       TEXT,
  whatsapp_opt_in INTEGER NOT NULL DEFAULT 0,
  whatsapp_opt_in_at TEXT,
  archived    INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_patients_phone ON patients(phone);
CREATE INDEX idx_patients_name ON patients(name COLLATE NOCASE);

CREATE TABLE counters (
  name   TEXT PRIMARY KEY,
  value  INTEGER NOT NULL
);

CREATE TABLE appointments (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,        -- shown to the patient, e.g. K7M2QX
  manage_token  TEXT NOT NULL,               -- secret for the patient's cancel/reschedule link
  patient_id    TEXT NOT NULL REFERENCES patients(id),
  service_id    TEXT NOT NULL REFERENCES services(id),
  date          TEXT NOT NULL,
  slot_start    TEXT NOT NULL,
  slot_end      TEXT NOT NULL,
  token_no      INTEGER NOT NULL,
  status        TEXT NOT NULL,
  source        TEXT NOT NULL,
  complaint     TEXT,
  referred      INTEGER NOT NULL DEFAULT 0,  -- test prescribed by the doctor
  is_followup   INTEGER NOT NULL DEFAULT 0,
  verified_at   TEXT,                        -- phone confirmed via WhatsApp or by staff
  status_changed_at TEXT,
  cancelled_reason TEXT,
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_appt_day ON appointments(date, service_id, slot_start);
CREATE INDEX idx_appt_patient ON appointments(patient_id, date);
CREATE UNIQUE INDEX idx_appt_token ON appointments(date, service_id, token_no) WHERE status NOT IN ('cancelled');

CREATE TABLE visits (
  id             TEXT PRIMARY KEY,
  patient_id     TEXT NOT NULL REFERENCES patients(id),
  appointment_id TEXT REFERENCES appointments(id),
  date           TEXT NOT NULL,
  complaints     TEXT,
  diagnosis      TEXT,
  prescription   TEXT,
  advice         TEXT,
  followup_date  TEXT,
  created_by     TEXT,
  updated_by     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_visits_patient ON visits(patient_id, date);
CREATE INDEX idx_visits_followup ON visits(followup_date);

CREATE TABLE vitals (
  id          TEXT PRIMARY KEY,
  patient_id  TEXT NOT NULL REFERENCES patients(id),
  visit_id    TEXT REFERENCES visits(id),
  recorded_at TEXT NOT NULL,
  bp_systolic INTEGER,
  bp_diastolic INTEGER,
  pulse       INTEGER,
  spo2        INTEGER,
  temperature_f REAL,
  weight_kg   REAL,
  height_cm   REAL,
  sugar_mgdl  INTEGER,
  notes       TEXT,
  recorded_by TEXT
);
CREATE INDEX idx_vitals_patient ON vitals(patient_id, recorded_at);

CREATE TABLE attachments (
  id          TEXT PRIMARY KEY,
  patient_id  TEXT NOT NULL REFERENCES patients(id),
  visit_id    TEXT REFERENCES visits(id),
  category    TEXT NOT NULL,                 -- xray, ncv_emg_eeg, mri_ct, lab, prescription, photo, other
  r2_key      TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  caption     TEXT,
  taken_on    TEXT,
  archived    INTEGER NOT NULL DEFAULT 0,
  uploaded_by TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_attach_patient ON attachments(patient_id, created_at);

CREATE TABLE notifications (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,               -- booking_confirmation, reminder_day_before, reminder_same_day, followup_due, followup_missed, validity_ending
  appointment_id TEXT REFERENCES appointments(id),
  visit_id      TEXT REFERENCES visits(id),
  patient_id    TEXT NOT NULL REFERENCES patients(id),
  phone         TEXT NOT NULL,
  scheduled_at  TEXT NOT NULL,               -- UTC
  status        TEXT NOT NULL DEFAULT 'pending',  -- pending, sending, sent, failed, skipped
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  provider_id   TEXT,
  sent_at       TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_notif_due ON notifications(status, scheduled_at);
-- SQLite treats NULLs as distinct in unique indexes, so coalesce them.
CREATE UNIQUE INDEX idx_notif_once ON notifications(kind, COALESCE(appointment_id, ''), COALESCE(visit_id, ''));

CREATE TABLE whatsapp_inbound (
  id          TEXT PRIMARY KEY,              -- Meta message id (dedupe)
  phone       TEXT NOT NULL,
  body        TEXT,
  received_at TEXT NOT NULL,
  handled     TEXT
);

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  user_id     TEXT,
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  detail      TEXT                           -- JSON diff/summary
);
CREATE INDEX idx_audit_entity ON audit_log(entity, entity_id);
CREATE INDEX idx_audit_at ON audit_log(at);
