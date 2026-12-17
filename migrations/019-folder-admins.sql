-- Delegated invitations never implied permission to edit another grant.
ALTER TABLE folder_invites ADD COLUMN can_manage BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE folder_access_event ADD COLUMN can_manage BOOLEAN NOT NULL DEFAULT FALSE;
