-- One combined bill per visit (consultation + tests + pharmacy), receipts and day-end collections.

CREATE TABLE bills (
  id             TEXT PRIMARY KEY,
  number         TEXT NOT NULL UNIQUE,        -- DSP/26-27/0001
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  patient_id     TEXT NOT NULL REFERENCES patients(id),
  date           TEXT NOT NULL,               -- IST date the money was collected
  items          TEXT NOT NULL,               -- JSON [{label, amount}]
  subtotal       INTEGER NOT NULL,
  discount       INTEGER NOT NULL DEFAULT 0,
  total          INTEGER NOT NULL,
  cash           INTEGER NOT NULL DEFAULT 0,
  upi            INTEGER NOT NULL DEFAULT 0,
  card           INTEGER NOT NULL DEFAULT 0,
  note           TEXT,
  cancelled      INTEGER NOT NULL DEFAULT 0,
  cancelled_reason TEXT,
  cancelled_by   TEXT,
  created_by     TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_bills_date ON bills(date);
CREATE INDEX idx_bills_patient ON bills(patient_id, created_at);
CREATE UNIQUE INDEX idx_bills_visit ON bills(appointment_id) WHERE cancelled = 0;
