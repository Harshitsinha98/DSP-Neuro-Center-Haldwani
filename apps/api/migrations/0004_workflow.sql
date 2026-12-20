-- In-clinic workflow: journey stage per visit, department tasks and the doctor's call button.

ALTER TABLE appointments ADD COLUMN stage TEXT;
ALTER TABLE appointments ADD COLUMN stage_at TEXT;
ALTER TABLE appointments ADD COLUMN return_to_doctor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE appointments ADD COLUMN doctor_id TEXT;
ALTER TABLE appointments ADD COLUMN sent_to_doctor_at TEXT;
CREATE INDEX idx_appt_stage ON appointments(date, stage);

ALTER TABLE users ADD COLUMN departments TEXT NOT NULL DEFAULT '[]';

ALTER TABLE attachments ADD COLUMN task_id TEXT;

CREATE TABLE tasks (
  id             TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  patient_id     TEXT NOT NULL REFERENCES patients(id),
  kind           TEXT NOT NULL,              -- vitals, test, pharmacy, note
  department     TEXT NOT NULL,              -- see packages/shared/src/workflow.ts
  title          TEXT NOT NULL,
  instructions   TEXT,
  assigned_to    TEXT REFERENCES users(id),  -- NULL = anyone in the department
  status         TEXT NOT NULL,              -- waiting, pending, in_progress, done, verified, cancelled
  result_note    TEXT,
  amount         INTEGER,                    -- pharmacy bill in rupees
  created_by     TEXT,
  created_at     TEXT NOT NULL,
  started_at     TEXT,
  started_by     TEXT,
  done_at        TEXT,
  done_by        TEXT,
  verified_at    TEXT,
  verified_by    TEXT,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_tasks_appt ON tasks(appointment_id);
CREATE INDEX idx_tasks_open ON tasks(department, status);
CREATE INDEX idx_tasks_assignee ON tasks(assigned_to, status);
CREATE INDEX idx_tasks_updated ON tasks(updated_at);

CREATE TABLE buzzes (
  id          TEXT PRIMARY KEY,
  from_user   TEXT NOT NULL REFERENCES users(id),
  target      TEXT NOT NULL,                 -- department key, usually 'reception'
  message     TEXT NOT NULL,
  appointment_id TEXT,
  created_at  TEXT NOT NULL,
  acked_at    TEXT,
  acked_by    TEXT
);
CREATE INDEX idx_buzz_open ON buzzes(target, acked_at);

-- Existing staff get departments from their job; existing arrivals get a stage.
UPDATE users SET departments = '["reception"]' WHERE role = 'staff' AND staff_type = 'reception';
UPDATE users SET departments = '["triage","xray","neuro"]' WHERE role = 'staff' AND staff_type = 'technician';
UPDATE users SET departments = '["triage","daycare"]' WHERE role = 'staff' AND staff_type = 'nurse';
UPDATE users SET departments = '["physio"]' WHERE role = 'staff' AND staff_type = 'physio';
UPDATE users SET departments = '["pharmacy"]' WHERE role = 'staff' AND staff_type = 'pharmacy';
UPDATE users SET permissions = json_insert(permissions, '$[#]', 'frontdesk.manage')
  WHERE role = 'staff' AND staff_type = 'reception' AND permissions NOT LIKE '%frontdesk.manage%';
UPDATE appointments SET stage = 'arrived', stage_at = status_changed_at WHERE status = 'arrived';
UPDATE appointments SET stage = 'with_doctor', stage_at = status_changed_at WHERE status = 'in_consultation';
UPDATE appointments SET stage = 'done', stage_at = status_changed_at WHERE status = 'completed';
