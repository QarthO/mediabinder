ALTER TABLE notification_preference ADD COLUMN push BOOLEAN NOT NULL DEFAULT TRUE;

-- One browser endpoint belongs to one account. The hash is for lookup,
-- the capability URL and both subscription keys stay encrypted together.
CREATE TABLE IF NOT EXISTS push_subscription (
  endpoint_hash BINARY(32) PRIMARY KEY,
  recipient VARCHAR(254) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  subscription TEXT NOT NULL,
  INDEX push_recipient (recipient)
);

CREATE TABLE IF NOT EXISTS push_delivery (
  notification_id INT UNSIGNED NOT NULL,
  endpoint_hash BINARY(32) NOT NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  due DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (notification_id,endpoint_hash),
  INDEX push_due (due),
  FOREIGN KEY (notification_id) REFERENCES notification(id) ON DELETE CASCADE,
  FOREIGN KEY (endpoint_hash) REFERENCES push_subscription(endpoint_hash) ON DELETE CASCADE
);
