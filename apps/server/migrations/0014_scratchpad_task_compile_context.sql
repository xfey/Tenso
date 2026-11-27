DROP TABLE IF EXISTS scratchpad_receipt_sources;
DROP TABLE IF EXISTS scratchpad_source_refs;
DROP TABLE IF EXISTS scratchpad_source_state;

CREATE TABLE scratchpad_source_state (
  id TEXT PRIMARY KEY CHECK (id = 'current'),
  cycle_start_cursor_created_at TEXT,
  cycle_start_cursor_message_id TEXT,
  refreshed_through_cursor_created_at TEXT,
  refreshed_through_cursor_message_id TEXT,
  dirty_since TEXT,
  in_flight_activity_ref TEXT,
  in_flight_started_at TEXT,
  last_completed_at TEXT,
  last_failed_at TEXT,
  backoff_until TEXT,
  updated_at TEXT NOT NULL,
  CHECK (
    (cycle_start_cursor_created_at IS NULL AND cycle_start_cursor_message_id IS NULL)
    OR (
      cycle_start_cursor_created_at IS NOT NULL
      AND cycle_start_cursor_message_id IS NOT NULL
    )
  ),
  CHECK (
    (
      refreshed_through_cursor_created_at IS NULL
      AND refreshed_through_cursor_message_id IS NULL
    )
    OR (
      refreshed_through_cursor_created_at IS NOT NULL
      AND refreshed_through_cursor_message_id IS NOT NULL
    )
  ),
  CHECK (
    (in_flight_activity_ref IS NULL AND in_flight_started_at IS NULL)
    OR (in_flight_activity_ref IS NOT NULL AND in_flight_started_at IS NOT NULL)
  )
);

CREATE TABLE scratchpad_source_refs (
  scratchpad_id TEXT NOT NULL DEFAULT 'current' CHECK (scratchpad_id = 'current'),
  message_id TEXT NOT NULL,
  source_scope TEXT NOT NULL DEFAULT 'main_chat' CHECK (source_scope = 'main_chat'),
  created_at TEXT NOT NULL,
  PRIMARY KEY (scratchpad_id, message_id),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX idx_scratchpad_source_refs_created_at
  ON scratchpad_source_refs (scratchpad_id, created_at ASC, message_id ASC);

CREATE TABLE scratchpad_receipt_sources (
  workflow_ref TEXT NOT NULL,
  message_id TEXT NOT NULL,
  source_scope TEXT NOT NULL DEFAULT 'main_chat' CHECK (source_scope = 'main_chat'),
  created_at TEXT NOT NULL,
  PRIMARY KEY (workflow_ref, message_id),
  FOREIGN KEY (workflow_ref) REFERENCES scratchpad_receipts(workflow_ref) ON DELETE CASCADE,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX idx_scratchpad_receipt_sources_created_at
  ON scratchpad_receipt_sources (workflow_ref, created_at ASC, message_id ASC);

CREATE TABLE active_task_compile_context (
  id TEXT PRIMARY KEY CHECK (id = 'current'),
  workflow_ref TEXT NOT NULL UNIQUE,
  captured_by_activity_ref TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  topic TEXT NOT NULL,
  background_summary TEXT NOT NULL,
  current_consensus_json TEXT NOT NULL CHECK (
    json_valid(current_consensus_json) AND json_type(current_consensus_json) = 'array'
  ),
  open_questions_json TEXT NOT NULL CHECK (
    json_valid(open_questions_json) AND json_type(open_questions_json) = 'array'
  ),
  task_changes_json TEXT NOT NULL CHECK (
    json_valid(task_changes_json) AND json_type(task_changes_json) = 'array'
  ),
  scratchpad_updated_at TEXT NOT NULL,
  source_window_after_created_at TEXT,
  source_window_after_message_id TEXT,
  source_window_through_created_at TEXT,
  source_window_through_message_id TEXT,
  CHECK (
    (source_window_after_created_at IS NULL AND source_window_after_message_id IS NULL)
    OR (
      source_window_after_created_at IS NOT NULL
      AND source_window_after_message_id IS NOT NULL
    )
  ),
  CHECK (
    (source_window_through_created_at IS NULL AND source_window_through_message_id IS NULL)
    OR (
      source_window_through_created_at IS NOT NULL
      AND source_window_through_message_id IS NOT NULL
    )
  ),
  CHECK (
    source_window_after_created_at IS NULL
    OR source_window_through_created_at IS NULL
    OR source_window_through_created_at > source_window_after_created_at
    OR (
      source_window_through_created_at = source_window_after_created_at
      AND source_window_through_message_id >= source_window_after_message_id
    )
  )
);

CREATE TRIGGER active_task_compile_context_immutable
BEFORE UPDATE ON active_task_compile_context
BEGIN
  SELECT RAISE(ABORT, 'active Task Compile Context is immutable');
END;

CREATE TABLE active_task_compile_context_sources (
  workflow_ref TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workflow_ref, message_id),
  FOREIGN KEY (workflow_ref) REFERENCES active_task_compile_context(workflow_ref)
    ON DELETE CASCADE,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX idx_active_task_compile_context_sources_order
  ON active_task_compile_context_sources (workflow_ref, created_at ASC, message_id ASC);

CREATE TRIGGER active_task_compile_context_sources_main_chat_only
BEFORE INSERT ON active_task_compile_context_sources
WHEN NOT EXISTS (
  SELECT 1
  FROM messages
  WHERE messages.id = NEW.message_id
    AND messages.scope_kind = 'main_chat'
)
BEGIN
  SELECT RAISE(ABORT, 'Task Compile Context source must be a main-chat message');
END;

CREATE TRIGGER active_task_compile_context_sources_immutable
BEFORE UPDATE ON active_task_compile_context_sources
BEGIN
  SELECT RAISE(ABORT, 'Task Compile Context sources are immutable');
END;
