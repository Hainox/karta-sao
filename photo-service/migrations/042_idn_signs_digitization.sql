-- Isolated IDN and road sign 1.17 photo slots (prefecture-only digitization layer).
-- Stable frame_id values come from the private catalog (photo-service/assets/idn-signs-points.json).
CREATE TABLE IF NOT EXISTS idn_sign_slot_photos (
  id uuid PRIMARY KEY,
  frame_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected')),
  photo_bytes bytea NOT NULL,
  photo_mime_type text NOT NULL CHECK (photo_mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  photo_filename text NOT NULL CHECK (char_length(photo_filename) BETWEEN 1 AND 180),
  photo_size integer NOT NULL CHECK (photo_size BETWEEN 1 AND 5242880),
  uploaded_by text NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  review_comment text NOT NULL DEFAULT '' CHECK (char_length(review_comment) <= 2000),
  reviewed_by text REFERENCES users(id),
  reviewed_at timestamptz,
  archived_at timestamptz,
  archived_by text REFERENCES users(id),
  archive_reason text CHECK (archive_reason IS NULL OR char_length(archive_reason) <= 2000)
);
CREATE INDEX IF NOT EXISTS idn_sign_slot_photos_frame_idx
  ON idn_sign_slot_photos(frame_id, uploaded_at DESC);
CREATE INDEX IF NOT EXISTS idn_sign_slot_photos_current_idx
  ON idn_sign_slot_photos(frame_id, uploaded_at DESC) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idn_sign_slot_photos_one_active_idx
  ON idn_sign_slot_photos(frame_id) WHERE status IN ('pending', 'accepted') AND archived_at IS NULL;

-- Immutable 1600 px JPEG previews for fast review cabinet browsing.
CREATE TABLE IF NOT EXISTS idn_sign_photo_previews (
  photo_id uuid PRIMARY KEY REFERENCES idn_sign_slot_photos(id) ON DELETE CASCADE,
  photo_bytes bytea NOT NULL,
  photo_mime_type text NOT NULL DEFAULT 'image/jpeg',
  photo_size integer NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
