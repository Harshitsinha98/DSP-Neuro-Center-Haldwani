-- Fixes from the full-system audit: tests-only visits, reports pending, report
-- sharing, priority patients, doctor leave, patient merge, bill cancel/re-bill,
-- discount reasons, separate firms (DSP / Lotus Diagnostic / Daksh Medical),
-- pharmacy idempotency and tax mode, purchase returns, day close, number voids,
-- sliding sessions and web push.

-- Tasks: why a test was removed, when the doctor saw the result, report due date.
ALTER TABLE tasks ADD COLUMN cancel_reason TEXT;
ALTER TABLE tasks ADD COLUMN result_seen_at TEXT;
ALTER TABLE tasks ADD COLUMN report_due TEXT;          -- status 'awaiting_report': sample taken, report later

-- Visits: priority (emergency) and the outside doctor who sent a tests-only patient.
ALTER TABLE appointments ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
ALTER TABLE appointments ADD COLUMN referred_by TEXT;

-- Tests-only visit (no consultation fee, not bookable online).
INSERT OR IGNORE INTO services (id, slug, code, category, name_en, name_hi, summary_en, summary_hi, duration_min, fee, show_fee, bookable_online, active, sort_order, updated_at)
VALUES ('svc_tests', 'tests-only', 'LAB', 'diagnostics', 'Tests only (Lotus Diagnostic)', 'केवल जाँच (लोटस डायग्नोस्टिक)', 'Lab, X-ray, CT, MRI, ultrasound or NCV without a consultation', 'बिना परामर्श के जाँच', 10, 0, 0, 0, 1, 90, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- Reports and files shared with the patient on WhatsApp.
ALTER TABLE attachments ADD COLUMN share_token TEXT;
ALTER TABLE attachments ADD COLUMN shared_at TEXT;

-- Bills: when it was cancelled (reported on that day), and why a discount was given.
ALTER TABLE bills ADD COLUMN cancelled_at TEXT;
ALTER TABLE bills ADD COLUMN discount_reason TEXT;
ALTER TABLE bills ADD COLUMN adjustments TEXT;          -- JSON: lines changed from the draft, with reason

-- QR payments: which firm's UPI it went to, refunds.
ALTER TABLE collect_requests ADD COLUMN firm TEXT NOT NULL DEFAULT 'dsp';   -- dsp, lotus, daksh
ALTER TABLE collect_requests ADD COLUMN refund_id TEXT;

-- Pharmacy: one bill per tap (client key), tax mode at the time of sale.
ALTER TABLE pharmacy_sales ADD COLUMN client_key TEXT;
CREATE UNIQUE INDEX idx_ph_sales_key ON pharmacy_sales(client_key) WHERE client_key IS NOT NULL;
ALTER TABLE pharmacy_sales ADD COLUMN tax_mode TEXT NOT NULL DEFAULT 'regular';  -- regular, composition, unregistered
ALTER TABLE pharmacy_sales ADD COLUMN cancelled_at TEXT;
ALTER TABLE pharmacy_returns ADD COLUMN date TEXT;     -- IST date (GST period)
ALTER TABLE pharmacy_returns ADD COLUMN refund_mode TEXT NOT NULL DEFAULT 'cash';
ALTER TABLE pharmacy_returns ADD COLUMN restock INTEGER NOT NULL DEFAULT 1;
UPDATE pharmacy_returns SET date = substr(datetime(created_at, '+330 minutes'), 1, 10) WHERE date IS NULL;
ALTER TABLE pharmacy_purchases ADD COLUMN supplier_total REAL;
ALTER TABLE pharmacy_purchases ADD COLUMN status TEXT NOT NULL DEFAULT 'active';  -- active, cancelled

-- Purchase returns to the supplier (debit notes).
CREATE TABLE pharmacy_purchase_returns (
  id          TEXT PRIMARY KEY,
  number      TEXT NOT NULL UNIQUE,         -- DN/26-27/0001
  supplier_id TEXT NOT NULL REFERENCES pharmacy_suppliers(id),
  purchase_id TEXT REFERENCES pharmacy_purchases(id),
  date        TEXT NOT NULL,
  lines       TEXT NOT NULL,                -- JSON [{batchId, itemId, name, batch, qty, rate, gstRate, amount}]
  total       REAL NOT NULL,
  reason      TEXT,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL
);

-- End-of-day cash close per counter.
CREATE TABLE day_close (
  date          TEXT NOT NULL,
  counter       TEXT NOT NULL,              -- reception, pharmacy
  opening_cash  INTEGER NOT NULL DEFAULT 0,
  expected_cash REAL NOT NULL,
  counted_cash  REAL NOT NULL,
  variance      REAL NOT NULL,
  totals        TEXT NOT NULL,              -- JSON snapshot by mode
  note          TEXT,
  closed_by     TEXT REFERENCES users(id),
  closed_at     TEXT NOT NULL,
  PRIMARY KEY (date, counter)
);

-- Invoice numbers taken but not used (a failed save), for the GST document summary.
CREATE TABLE number_voids (
  series     TEXT NOT NULL,                 -- DSP, LD, PH, CN, DN, RX
  number     TEXT NOT NULL PRIMARY KEY,
  reason     TEXT,
  created_at TEXT NOT NULL
);

-- A doctor's days off (their OPD is closed; the rest of the clinic is open).
CREATE TABLE doctor_leave (
  doctor_id  TEXT NOT NULL REFERENCES users(id),
  date       TEXT NOT NULL,
  reason     TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (doctor_id, date)
);

-- Duplicate patient records merged into one.
ALTER TABLE patients ADD COLUMN merged_into TEXT REFERENCES patients(id);
CREATE UNIQUE INDEX idx_patients_phone_name ON patients(phone, lower(trim(name))) WHERE merged_into IS NULL AND archived = 0;

-- One visit record per appointment.
CREATE UNIQUE INDEX idx_visits_appt ON visits(appointment_id) WHERE appointment_id IS NOT NULL;

-- Sessions stay alive while used.
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;

-- Web push for buzzes and new tasks on phones.
CREATE TABLE push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_push_user ON push_subscriptions(user_id);

-- Money rules the admin can change in Settings → Billing rules.
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('billing',
 '{"discountCapPct":10,"pharmacyDiscountCapPct":20,"requireUtr":true,"returnDays":7}',
 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
