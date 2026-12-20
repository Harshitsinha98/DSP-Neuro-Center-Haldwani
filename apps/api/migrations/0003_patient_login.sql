-- Patients can sign in with their mobile number and a WhatsApp OTP to see all their bookings.

CREATE TABLE otp_codes (
  phone       TEXT PRIMARY KEY,              -- 91XXXXXXXXXX, one active code per number
  code_hash   TEXT NOT NULL,                 -- SHA-256(phone:code)
  expires_at  TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE TABLE patient_sessions (
  id          TEXT PRIMARY KEY,              -- SHA-256 of the cookie token
  phone       TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_patient_sessions_phone ON patient_sessions(phone);
