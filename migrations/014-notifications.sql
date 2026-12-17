-- An invitation can arrive before the recipient first signs in. Reads and
-- updates always require the verified email on the active account.
CREATE TABLE IF NOT EXISTS notification_preference (
  recipient VARCHAR(254) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind ENUM('invited','removed','added') NOT NULL,
  in_app BOOLEAN NOT NULL,
  email BOOLEAN NOT NULL,
  PRIMARY KEY (recipient,kind)
);
-- A row doubles as durable outgoing mail. Clearing the inbox is independent
-- from delivery. A NULL next_delivery means there is no more work.
CREATE TABLE IF NOT EXISTS notification (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  recipient VARCHAR(254) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  owner_id VARCHAR(36) NOT NULL,
  folder_id VARCHAR(255) NULL,
  folder_name VARCHAR(255) NOT NULL,
  kind ENUM('invited','removed','added') NOT NULL,
  item_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  read_at DATETIME(3) NULL,
  visible BOOLEAN NOT NULL,
  delivery_key CHAR(36) CHARACTER SET ascii NOT NULL,
  next_delivery DATETIME(3) NULL,
  attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  delivered_at DATETIME(3) NULL,
  INDEX notification_inbox (recipient,visible,id),
  INDEX notification_delivery (next_delivery,id),
  INDEX notification_folder (owner_id,folder_id,recipient)
);
