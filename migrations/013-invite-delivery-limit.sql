-- Keep a single counter per sender. Revoking an invitation must not reset
-- the mail limit, and the counter does not retain recipient addresses.
CREATE TABLE IF NOT EXISTS folder_invite_quota (
  owner_id VARCHAR(36) PRIMARY KEY,
  since DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  sent INT UNSIGNED NOT NULL DEFAULT 0
);
