-- Community library of student-uploaded Notes & Previous Year Question Papers (PYQs)
-- Enables anonymous RAG comparison and repeated-question detection across years.

CREATE TABLE IF NOT EXISTS library_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('pyq', 'notes')),
  title TEXT NOT NULL,
  level TEXT NOT NULL,            -- School, Diploma, Undergraduate, Degree, Postgraduate
  institution TEXT NOT NULL,      -- University or Board name
  branch TEXT NOT NULL,           -- Department / Stream / Branch
  semester TEXT NOT NULL,         -- Semester / Class / Year
  subject TEXT NOT NULL,          -- Subject name or code
  exam_year TEXT DEFAULT '',      -- e.g. 2024, 2023, etc. (for PYQs)
  extracted_text TEXT NOT NULL,   -- Searchable extracted text for matching
  questions_json TEXT DEFAULT '[]', -- Extracted individual questions (JSON array of strings)
  topics_json TEXT DEFAULT '[]',    -- Extracted topic tags (JSON array of strings)
  r2_key TEXT,                    -- Optional R2 object key for downloadable original file
  file_name TEXT DEFAULT '',
  file_size INTEGER DEFAULT 0,
  page_count INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_library_lookup
  ON library_items (kind, level, branch, subject);

CREATE INDEX IF NOT EXISTS idx_library_institution
  ON library_items (institution, subject, exam_year);

CREATE TABLE IF NOT EXISTS study_generations (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL CHECK (source_type IN ('pdf', 'youtube', 'docx')),
  subject TEXT NOT NULL,
  level TEXT NOT NULL,
  branch TEXT NOT NULL,
  module_scope TEXT DEFAULT '',
  engine_used TEXT NOT NULL,      -- 'workers-ai' | 'gemini' | 'fallback'
  pyq_matches_count INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
