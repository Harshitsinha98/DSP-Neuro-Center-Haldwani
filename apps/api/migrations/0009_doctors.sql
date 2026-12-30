-- More than one doctor: profiles, per-doctor rights and record access,
-- doctor on services and visits, one prescription per doctor per visit,
-- WhatsApp sending state for prescriptions, and prescription templates.
PRAGMA defer_foreign_keys = true;

CREATE TABLE doctor_profiles (
  user_id        TEXT PRIMARY KEY REFERENCES users(id),
  name_hi        TEXT NOT NULL DEFAULT '',
  speciality_en  TEXT NOT NULL DEFAULT '',
  speciality_hi  TEXT NOT NULL DEFAULT '',
  degrees_en     TEXT NOT NULL DEFAULT '',
  degrees_hi     TEXT NOT NULL DEFAULT '',
  title_en       TEXT NOT NULL DEFAULT '',     -- e.g. Senior Consultant Neurosurgeon
  title_hi       TEXT NOT NULL DEFAULT '',
  reg_no         TEXT NOT NULL DEFAULT '',
  lines_en       TEXT NOT NULL DEFAULT '[]',   -- extra letterhead lines (JSON array)
  lines_hi       TEXT NOT NULL DEFAULT '[]',
  is_primary     INTEGER NOT NULL DEFAULT 0,   -- the clinic's own doctor; owns unassigned visits
  fee_mode       TEXT NOT NULL DEFAULT 'none' CHECK (fee_mode IN ('none','extra')), -- referral: no extra fee, or add `fee`
  fee            INTEGER,
  record_access  TEXT NOT NULL DEFAULT '{"scope":"all","hide":[]}',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
-- Existing doctors and the admin doctor take their letterhead from the current pad.
INSERT INTO doctor_profiles (user_id, name_hi, speciality_en, speciality_hi, degrees_en, degrees_hi, title_en, title_hi, reg_no, lines_en, lines_hi, created_at, updated_at)
  SELECT u.id,
         COALESCE(json_extract(s.value, '$.doctorNameHi'), ''),
         'Neurosurgery', 'न्यूरोसर्जरी',
         COALESCE(json_extract(s.value, '$.degreesEn'), ''), COALESCE(json_extract(s.value, '$.degreesHi'), ''),
         COALESCE(json_extract(s.value, '$.titleEn'), ''), COALESCE(json_extract(s.value, '$.titleHi'), ''),
         COALESCE(json_extract(s.value, '$.regNo'), ''),
         COALESCE(json_extract(s.value, '$.linesEn'), '[]'), COALESCE(json_extract(s.value, '$.linesHi'), '[]'),
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM users u LEFT JOIN settings s ON s.key = 'rx_pad' WHERE u.role IN ('admin', 'doctor');
UPDATE doctor_profiles SET is_primary = 1 WHERE user_id = (SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1);

-- Doctors' rights become per person; existing doctors keep what they had.
UPDATE users SET permissions = '["bookings.view","bookings.manage","frontdesk.manage","patients.view","patients.manage","records.vitals","records.upload","records.clinical","staff.manage","settings.manage","reports.view"]'
  WHERE role = 'doctor';

ALTER TABLE services ADD COLUMN doctor_id TEXT REFERENCES users(id);      -- NULL = the primary doctor
-- appointments.doctor_id already exists (0004): NULL = the service's doctor.

-- Prescriptions: one per doctor per visit (was one per visit).
CREATE TABLE rx_copy AS SELECT * FROM prescriptions;
CREATE TABLE pj_copy AS SELECT * FROM print_jobs;
DROP TABLE print_jobs;
DROP TABLE prescriptions;
CREATE TABLE prescriptions (
  id              TEXT PRIMARY KEY,
  number          TEXT UNIQUE,
  appointment_id  TEXT NOT NULL REFERENCES appointments(id),
  patient_id      TEXT NOT NULL REFERENCES patients(id),
  doctor_id       TEXT NOT NULL REFERENCES users(id),
  data            TEXT NOT NULL,
  status          TEXT NOT NULL,               -- draft, final
  version         INTEGER NOT NULL DEFAULT 0,
  share_token     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  signed_at       TEXT,
  wa_mode         TEXT NOT NULL DEFAULT 'auto', -- auto (when the visit's consultations are over), now, off
  wa_sent_version INTEGER NOT NULL DEFAULT 0    -- version last sent on WhatsApp
);
CREATE UNIQUE INDEX idx_rx_visit_doctor ON prescriptions(appointment_id, doctor_id);
CREATE INDEX idx_rx_patient ON prescriptions(patient_id, created_at);
CREATE INDEX idx_rx_send ON prescriptions(status, wa_mode, signed_at);
INSERT INTO prescriptions (id, number, appointment_id, patient_id, doctor_id, data, status, version, share_token, created_at, updated_at, signed_at, wa_mode, wa_sent_version)
  SELECT id, number, appointment_id, patient_id, doctor_id, data, status, version, share_token, created_at, updated_at, signed_at, 'auto', version FROM rx_copy;
CREATE TABLE print_jobs (
  id              TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL REFERENCES prescriptions(id),
  target          TEXT NOT NULL DEFAULT 'reception',
  created_by      TEXT,
  created_at      TEXT NOT NULL,
  printed_at      TEXT,
  printed_by      TEXT
);
CREATE INDEX idx_print_open ON print_jobs(target, printed_at);
INSERT INTO print_jobs SELECT * FROM pj_copy;
DROP TABLE rx_copy;
DROP TABLE pj_copy;

-- Saved prescription sets ("PIVD L4-L5": medicines, advice, tests) per doctor.
CREATE TABLE rx_templates (
  id          TEXT PRIMARY KEY,
  doctor_id   TEXT NOT NULL REFERENCES users(id),
  name        TEXT NOT NULL,
  data        TEXT NOT NULL,
  uses        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_rx_templates_doctor ON rx_templates(doctor_id, name);
