-- Legacy links prove access, not ownership. Keep all curation and restore
-- availability only after the service account has checked and scanned the root.
UPDATE media SET available=FALSE;
INSERT INTO drive_sync_state(user_id,requested) SELECT DISTINCT user_id,1 FROM drive_folder
ON DUPLICATE KEY UPDATE requested=requested+1,next_attempt=NOW(3),watch_next_check=NOW(3);
DELETE FROM drive_watch;
