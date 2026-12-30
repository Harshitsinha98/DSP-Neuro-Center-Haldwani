-- Online OPD fee payments (Razorpay) and digital prescriptions.

CREATE TABLE payments (
  id             TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  patient_id     TEXT NOT NULL REFERENCES patients(id),
  provider       TEXT NOT NULL DEFAULT 'razorpay',
  order_id       TEXT NOT NULL UNIQUE,
  payment_id     TEXT,
  amount         INTEGER NOT NULL,            -- rupees
  status         TEXT NOT NULL,               -- created, paid, failed, refund_due, refunded
  method         TEXT,
  refund_id      TEXT,
  created_at     TEXT NOT NULL,
  paid_at        TEXT,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_payments_appt ON payments(appointment_id, status);
CREATE INDEX idx_payments_paid ON payments(paid_at);

ALTER TABLE bills ADD COLUMN online INTEGER NOT NULL DEFAULT 0;

CREATE TABLE prescriptions (
  id             TEXT PRIMARY KEY,
  number         TEXT UNIQUE,                 -- RX/26-27/0001 once signed
  appointment_id TEXT NOT NULL UNIQUE REFERENCES appointments(id),
  patient_id     TEXT NOT NULL REFERENCES patients(id),
  doctor_id      TEXT NOT NULL REFERENCES users(id),
  data           TEXT NOT NULL,               -- JSON, see apps/api/src/routes/prescriptions.ts
  status         TEXT NOT NULL,               -- draft, final
  version        INTEGER NOT NULL DEFAULT 0,
  share_token    TEXT NOT NULL,               -- secret for the patient's link
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  signed_at      TEXT
);
CREATE INDEX idx_rx_patient ON prescriptions(patient_id, created_at);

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

INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
('rx_pad', '{"doctorNameEn":"Dr. Deepak Singh Panwar","doctorNameHi":"डा. दीपक सिंह पँवार","degreesEn":"M.B.B.S., M.S., M.Ch.","degreesHi":"एम.बी.बी.एस., एम.एस., एम.सीएच.","titleEn":"Senior Consultant Neurosurgeon","titleHi":"वरिष्ठ परामर्शदाता न्यूरोसर्जन","regNo":"UK MCI : 3000","linesEn":["Ex. Senior Neurosurgeon, Base Hospital, Haldwani","Ex. Sr. Neurosurgeon, Sushila Tiwari Hospital, Haldwani"],"linesHi":["पूर्व वरिष्ठ न्यूरोसर्जन, बेस हॉस्पिटल, हल्द्वानी","पूर्व न्यूरोसर्जन, सुशीला तिवारी हॉस्पिटल, हल्द्वानी"],"timingEn":"10.00 am to 2.00 pm · 4.00 pm to 6.00 pm","closedHi":"रविवार पूर्ण अवकाश","footerNote":"Not for Medico legal"}', '2026-01-01T00:00:00Z');
