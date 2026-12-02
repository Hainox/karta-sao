ALTER TABLE yard_path_slot_photos ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE yard_path_slot_photos ADD COLUMN IF NOT EXISTS archived_by text REFERENCES users(id);
ALTER TABLE yard_path_slot_photos ADD COLUMN IF NOT EXISTS archive_reason text;
DROP INDEX IF EXISTS yard_path_slot_photos_one_active_idx;
CREATE UNIQUE INDEX yard_path_slot_photos_one_active_idx ON yard_path_slot_photos(frame_id) WHERE status IN ('pending','accepted') AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS yard_path_slot_photos_current_idx ON yard_path_slot_photos(frame_id, uploaded_at DESC) WHERE archived_at IS NULL;

ALTER TABLE stair_slot_photos ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE stair_slot_photos ADD COLUMN IF NOT EXISTS archived_by text REFERENCES users(id);
ALTER TABLE stair_slot_photos ADD COLUMN IF NOT EXISTS archive_reason text;
DROP INDEX IF EXISTS stair_slot_photos_one_active_idx;
CREATE UNIQUE INDEX stair_slot_photos_one_active_idx ON stair_slot_photos(frame_id) WHERE status IN ('pending','accepted') AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS stair_slot_photos_current_idx ON stair_slot_photos(frame_id, uploaded_at DESC) WHERE archived_at IS NULL;
