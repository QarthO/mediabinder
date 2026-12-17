-- Keep the physical copy for attribution across catalog merges. An event
-- belongs to the folder through which it was accessed, never every duplicate.
ALTER TABLE folder_access_event
  MODIFY operation ENUM('invited','changed','removed','viewed','played','downloaded') NOT NULL,
  ADD COLUMN media_id VARCHAR(36) NULL,
  ADD COLUMN media_name VARCHAR(255) NULL,
  ADD INDEX media_activity (owner_id, media_id, operation);
