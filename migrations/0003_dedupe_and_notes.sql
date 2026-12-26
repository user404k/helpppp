-- Add exact byte-for-byte SHA-256 deduplication and saved generated notes for Library
ALTER TABLE library_items ADD COLUMN content_hash TEXT;
ALTER TABLE library_items ADD COLUMN notes_json TEXT DEFAULT '';
ALTER TABLE library_items ADD COLUMN source_kind TEXT DEFAULT 'upload';

UPDATE library_items
SET source_kind = 'seed'
WHERE id LIKE 'seed-%';

CREATE UNIQUE INDEX IF NOT EXISTS idx_library_content_hash
  ON library_items (content_hash)
  WHERE content_hash IS NOT NULL AND content_hash != '';
