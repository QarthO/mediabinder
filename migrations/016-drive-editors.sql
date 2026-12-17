-- Before editor linking, every verified source belonged to its Drive owner.
ALTER TABLE drive_folder ADD COLUMN is_editor BOOLEAN NOT NULL DEFAULT FALSE;
