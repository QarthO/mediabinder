-- Original invitations included downloads. New clients send an explicit list.
ALTER TABLE folder_invites ADD COLUMN rights JSON NOT NULL DEFAULT (JSON_ARRAY('download'));
ALTER TABLE folder_access_event ADD COLUMN rights JSON NOT NULL DEFAULT (JSON_ARRAY('download'));
