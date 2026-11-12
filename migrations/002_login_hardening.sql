-- TOTP codes are single-use: remember the last accepted 30-second step per user.
ALTER TABLE users ADD COLUMN last_totp_step bigint NOT NULL DEFAULT 0;
