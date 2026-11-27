ALTER TABLE read_notification_events RENAME TO read_notification_events_old;

CREATE TABLE read_notification_events (
  event_cursor INTEGER PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('chat', 'worklist', 'references', 'skills')),
  source_kind TEXT NOT NULL CHECK (length(source_kind) > 0),
  source_ref TEXT NOT NULL CHECK (length(source_ref) > 0),
  actor_kind TEXT CHECK (
    actor_kind IS NULL OR actor_kind IN ('human', 'system', 'agent')
  ),
  actor_ref TEXT,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

INSERT INTO read_notification_events (
  event_cursor,
  scope,
  source_kind,
  source_ref,
  actor_kind,
  actor_ref,
  occurred_at,
  created_at
)
SELECT
  event_cursor,
  scope,
  source_kind,
  source_ref,
  actor_kind,
  actor_ref,
  occurred_at,
  created_at
FROM read_notification_events_old;

DROP TABLE read_notification_events_old;

CREATE INDEX idx_read_notification_events_scope_cursor
  ON read_notification_events (scope, event_cursor);

CREATE INDEX idx_read_notification_events_scope_occurred
  ON read_notification_events (scope, occurred_at, event_cursor);

ALTER TABLE read_state_cursors RENAME TO read_state_cursors_old;

CREATE TABLE read_state_cursors (
  account_ref TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('chat', 'worklist', 'references', 'skills')),
  read_event_cursor INTEGER NOT NULL DEFAULT 0 CHECK (read_event_cursor >= 0),
  read_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_ref, scope)
);

INSERT INTO read_state_cursors (
  account_ref,
  scope,
  read_event_cursor,
  read_at,
  updated_at
)
SELECT
  account_ref,
  scope,
  read_event_cursor,
  read_at,
  updated_at
FROM read_state_cursors_old;

DROP TABLE read_state_cursors_old;

CREATE INDEX idx_read_state_cursors_account
  ON read_state_cursors (account_ref);
