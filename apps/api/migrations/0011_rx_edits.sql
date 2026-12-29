-- Doctors and the admin may correct any prescription, including another doctor's.
-- The prescription keeps its doctor and number; the last person who changed it is recorded.
ALTER TABLE prescriptions ADD COLUMN edited_by TEXT REFERENCES users(id);
ALTER TABLE prescriptions ADD COLUMN edited_at TEXT;
