-- Security fixes (audit area D).

-- Patient links (prescription, Daksh pharmacy bill, Lotus lab bill) work for
-- 180 days from when the document was signed/made or last shared by staff.
-- Sharing again (portal "Send on WhatsApp" / "Share") sets shared_at and renews the link.
ALTER TABLE prescriptions ADD COLUMN shared_at TEXT;
ALTER TABLE pharmacy_sales ADD COLUMN shared_at TEXT;
ALTER TABLE lab_invoices ADD COLUMN shared_at TEXT;

-- Read audit ("who opened this file") looks up recent rows per record.
CREATE INDEX IF NOT EXISTS idx_audit_entity_at ON audit_log(entity_id, at);

-- Daily clean-up of expired sessions, codes and rate-limit counters.
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_patient_sessions_expires ON patient_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_login_attempts_window ON login_attempts(window_start);

-- Sweep of online bookings never confirmed (auto-cancel).
CREATE INDEX IF NOT EXISTS idx_appt_unverified ON appointments(status, source) WHERE verified_at IS NULL;
