-- Staff log in with a username instead of their mobile number.
-- The mobile stays on the account as contact information.
ALTER TABLE users ADD COLUMN username TEXT;
-- Existing accounts get a placeholder (u + last 6 digits of the mobile); the admin renames them in Staff.
UPDATE users SET username = 'u' || substr(phone, -6) WHERE username IS NULL;
CREATE UNIQUE INDEX idx_users_username ON users(username);
