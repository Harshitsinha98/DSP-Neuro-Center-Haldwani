-- Workflow fixes: when the patient actually arrived, so the vitals checked at
-- verify are the ones taken on this visit (not any vitals in the last 12 hours).

ALTER TABLE appointments ADD COLUMN arrived_at TEXT;
-- Best guess for visits already in the clinic: the last status change.
UPDATE appointments SET arrived_at = status_changed_at WHERE arrived_at IS NULL AND stage IS NOT NULL;
