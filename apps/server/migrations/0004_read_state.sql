CREATE TABLE IF NOT EXISTS read_notification_events (
  event_cursor INTEGER PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('chat', 'worklist')),
  source_kind TEXT NOT NULL CHECK (length(source_kind) > 0),
  source_ref TEXT NOT NULL CHECK (length(source_ref) > 0),
  actor_kind TEXT CHECK (
    actor_kind IS NULL OR actor_kind IN ('human', 'system', 'agent')
  ),
  actor_ref TEXT,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_read_notification_events_scope_cursor
  ON read_notification_events (scope, event_cursor);

CREATE INDEX IF NOT EXISTS idx_read_notification_events_scope_occurred
  ON read_notification_events (scope, occurred_at, event_cursor);

CREATE TABLE IF NOT EXISTS read_state_cursors (
  account_ref TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('chat', 'worklist')),
  read_event_cursor INTEGER NOT NULL DEFAULT 0 CHECK (read_event_cursor >= 0),
  read_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_ref, scope)
);

CREATE INDEX IF NOT EXISTS idx_read_state_cursors_account
  ON read_state_cursors (account_ref);

INSERT INTO read_notification_events (
  scope,
  source_kind,
  source_ref,
  actor_kind,
  actor_ref,
  occurred_at,
  created_at
)
SELECT
  'chat',
  'message',
  id,
  author_kind,
  author_ref,
  created_at,
  created_at
FROM messages;

INSERT INTO read_notification_events (
  scope,
  source_kind,
  source_ref,
  occurred_at,
  created_at
)
SELECT
  'worklist',
  'task_module',
  id,
  COALESCE(updated_at, created_at),
  COALESCE(updated_at, created_at)
FROM task_modules;

INSERT INTO read_notification_events (
  scope,
  source_kind,
  source_ref,
  occurred_at,
  created_at
)
SELECT
  'worklist',
  'task',
  id,
  updated_at,
  updated_at
FROM tasks;

INSERT INTO read_notification_events (
  scope,
  source_kind,
  source_ref,
  occurred_at,
  created_at
)
SELECT
  'worklist',
  'task_detail',
  task_id,
  updated_at,
  updated_at
FROM task_details;

INSERT INTO read_notification_events (
  scope,
  source_kind,
  source_ref,
  occurred_at,
  created_at
)
SELECT
  'worklist',
  'run_result',
  id,
  created_at,
  created_at
FROM run_results;
