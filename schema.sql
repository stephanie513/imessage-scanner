-- Simple local SQLite schema for storing extracted tasks
-- Run: sqlite3 tasks.db < schema.sql

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT DEFAULT 'medium',  -- low | medium | high | urgent
  category TEXT DEFAULT 'other',   -- scheduling | follow_up | introduction | report | operations | other
  status TEXT DEFAULT 'todo',      -- todo | in_progress | done
  source TEXT DEFAULT 'imessage',
  contact_name TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT
);

-- Tracking table to avoid re-processing messages
CREATE TABLE IF NOT EXISTS processed_messages (
  message_rowid INTEGER PRIMARY KEY,
  processed_at TEXT DEFAULT CURRENT_TIMESTAMP
);
