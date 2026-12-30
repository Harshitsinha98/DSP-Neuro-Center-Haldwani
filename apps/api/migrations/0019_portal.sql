-- Portal round 2: web push looks up the buzzes a request just created
-- (services/push.ts pushNewWork), by sender and time.
CREATE INDEX IF NOT EXISTS idx_buzz_from ON buzzes(from_user, created_at);
