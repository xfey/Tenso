CREATE TABLE IF NOT EXISTS scratchpad_source_state (
  id TEXT PRIMARY KEY CHECK (id = 'current'),
  main_chat_cursor_created_at TEXT,
  main_chat_cursor_message_id TEXT,
  task_compile_cursor_submitted_at TEXT,
  task_compile_cursor_round_id TEXT,
  dirty_since TEXT,
  in_flight_activity_ref TEXT,
  in_flight_started_at TEXT,
  last_completed_at TEXT,
  last_failed_at TEXT,
  backoff_until TEXT,
  updated_at TEXT NOT NULL,
  CHECK (
    (main_chat_cursor_created_at IS NULL AND main_chat_cursor_message_id IS NULL)
    OR (main_chat_cursor_created_at IS NOT NULL AND main_chat_cursor_message_id IS NOT NULL)
  ),
  CHECK (
    (task_compile_cursor_submitted_at IS NULL AND task_compile_cursor_round_id IS NULL)
    OR (
      task_compile_cursor_submitted_at IS NOT NULL
      AND task_compile_cursor_round_id IS NOT NULL
    )
  ),
  CHECK (
    (in_flight_activity_ref IS NULL AND in_flight_started_at IS NULL)
    OR (in_flight_activity_ref IS NOT NULL AND in_flight_started_at IS NOT NULL)
  )
);
