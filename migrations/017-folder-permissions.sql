ALTER TABLE folder_invites
  ADD COLUMN can_invite BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN can_remove BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE folder_access_event (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_id VARCHAR(36) NOT NULL,
  folder_id VARCHAR(255) NOT NULL,
  actor VARCHAR(254) NOT NULL,
  email VARCHAR(254) NOT NULL,
  operation ENUM('invited','changed','removed') NOT NULL,
  can_invite BOOLEAN NOT NULL,
  can_remove BOOLEAN NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX access_history (owner_id, id),
  FOREIGN KEY (owner_id, folder_id) REFERENCES drive_folder(user_id, folder_id) ON DELETE CASCADE
);
