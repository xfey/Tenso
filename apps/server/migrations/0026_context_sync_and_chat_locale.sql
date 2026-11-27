-- A started automatic maintenance attempt is not automatically replayable.
-- Keys refer to task/result identities, not mutable repository HEAD or chat.
CREATE TABLE context_sync_completion_attempts (
  batch_key TEXT PRIMARY KEY NOT NULL,
  workflow_ref TEXT NOT NULL UNIQUE,
  started_at TEXT NOT NULL
);

-- Static failure notices retain their language across queueing and recovery.
-- Older requests have no captured preference and retain the English fallback.
ALTER TABLE chat_requests ADD COLUMN notice_locale TEXT NOT NULL DEFAULT 'en'
  CHECK (notice_locale IN ('en', 'zh-Hans', 'zh-Hant'));
