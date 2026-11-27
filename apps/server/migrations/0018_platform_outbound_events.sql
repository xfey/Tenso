CREATE TABLE platform_outbound_intents_v2 (
  intent_ref TEXT PRIMARY KEY CHECK (intent_ref GLOB 'idem_*'),
  platform TEXT NOT NULL CHECK (platform = 'feishu'),
  installation_ref TEXT NOT NULL,
  binding_ref TEXT NOT NULL,
  event_kind TEXT NOT NULL CHECK (
    event_kind IN ('chat_response', 'needs_input', 'task_completed', 'task_failed')
  ),
  event_key TEXT NOT NULL UNIQUE,
  subject_kind TEXT NOT NULL CHECK (
    subject_kind IN ('message', 'clarification_round', 'approval_request', 'task_result')
  ),
  subject_ref TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('project', 'work')),
  trigger_message_id TEXT,
  canonical_message_id TEXT UNIQUE,
  content_text TEXT CHECK (content_text IS NULL OR length(content_text) BETWEEN 1 AND 4000),
  disposition TEXT NOT NULL CHECK (
    disposition IN ('pending', 'sending', 'retry_wait', 'handed_off', 'terminal')
  ),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  delivery_ref TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  handed_off_at TEXT,
  FOREIGN KEY (trigger_message_id) REFERENCES messages(id) ON DELETE RESTRICT,
  FOREIGN KEY (canonical_message_id) REFERENCES messages(id) ON DELETE RESTRICT,
  CHECK (canonical_message_id IS NOT NULL OR content_text IS NOT NULL),
  CHECK (
    event_kind != 'chat_response'
    OR (
      trigger_message_id IS NOT NULL
      AND canonical_message_id IS NOT NULL
      AND subject_kind = 'message'
      AND target_kind = 'project'
      AND content_text IS NULL
    )
  ),
  CHECK (
    (disposition = 'handed_off' AND delivery_ref IS NOT NULL AND handed_off_at IS NOT NULL)
    OR disposition != 'handed_off'
  )
);

INSERT INTO platform_outbound_intents_v2 (
  intent_ref,
  platform,
  installation_ref,
  binding_ref,
  event_kind,
  event_key,
  subject_kind,
  subject_ref,
  target_kind,
  trigger_message_id,
  canonical_message_id,
  content_text,
  disposition,
  attempt_count,
  next_attempt_at,
  last_attempt_at,
  delivery_ref,
  error_code,
  created_at,
  updated_at,
  handed_off_at
)
SELECT
  intent_ref,
  platform,
  installation_ref,
  binding_ref,
  'chat_response',
  'chat_response:' || canonical_message_id,
  'message',
  canonical_message_id,
  'project',
  trigger_message_id,
  canonical_message_id,
  NULL,
  disposition,
  attempt_count,
  next_attempt_at,
  last_attempt_at,
  delivery_ref,
  error_code,
  created_at,
  updated_at,
  handed_off_at
FROM platform_outbound_intents;

DROP TABLE platform_outbound_intents;
ALTER TABLE platform_outbound_intents_v2 RENAME TO platform_outbound_intents;

CREATE INDEX platform_outbound_intents_due
  ON platform_outbound_intents (disposition, next_attempt_at, created_at, intent_ref);

CREATE INDEX platform_outbound_intents_trigger
  ON platform_outbound_intents (trigger_message_id, created_at, intent_ref);

CREATE INDEX platform_outbound_intents_event
  ON platform_outbound_intents (event_kind, subject_kind, subject_ref, created_at);

CREATE TABLE platform_outbound_event_capture_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  capture_after TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
