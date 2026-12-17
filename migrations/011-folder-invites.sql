-- A grant belongs to one linked root. Removing the root revokes its grants.
-- Email is canonicalized on write and matched only against verified accounts.
ALTER TABLE drive_folder ADD COLUMN verified BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS folder_invites (
  owner_id VARCHAR(36) NOT NULL,
  folder_id VARCHAR(255) NOT NULL,
  email VARCHAR(254) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (owner_id, folder_id, email),
  INDEX invite_recipient (email),
  FOREIGN KEY (owner_id, folder_id) REFERENCES drive_folder(user_id, folder_id) ON DELETE CASCADE
);
