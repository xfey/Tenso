CREATE TABLE control_plane_intents (
  intent_id TEXT PRIMARY KEY CHECK (
    intent_id GLOB 'intent_[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]*'
    AND length(intent_id) = 33
  ),
  kind TEXT NOT NULL CHECK (
    kind IN (
      'task_compile_start',
      'task_compile_continuation',
      'task_bound_follow_up',
      'scratchpad_refresh',
      'reference_summary_refresh',
      'run_dispatch'
    )
  ),
  owner_kind TEXT NOT NULL CHECK (
    owner_kind IN (
      'task_compile',
      'clarification_round',
      'scratchpad',
      'reference_summary',
      'task_run'
    )
  ),
  owner_ref TEXT NOT NULL CHECK (length(owner_ref) BETWEEN 1 AND 512),
  dedupe_key TEXT NOT NULL UNIQUE CHECK (length(dedupe_key) BETWEEN 1 AND 512),
  lane TEXT NOT NULL CHECK (lane IN ('foreground', 'scratchpad_background', 'run')),
  priority INTEGER NOT NULL DEFAULT 100 CHECK (priority >= 0),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (
    state IN ('pending', 'claimed', 'running', 'completed', 'failed', 'cancelled')
  ),
  available_at TEXT NOT NULL,
  claim_token TEXT CHECK (claim_token IS NULL OR length(claim_token) BETWEEN 1 AND 256),
  lease_expires_at TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error_code TEXT CHECK (
    last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 128
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  CHECK (
    (
      state = 'pending'
      AND claim_token IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NULL
    )
    OR (
      state IN ('claimed', 'running')
      AND claim_token IS NOT NULL
      AND lease_expires_at IS NOT NULL
      AND completed_at IS NULL
    )
    OR (
      state IN ('completed', 'failed', 'cancelled')
      AND claim_token IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NOT NULL
    )
  )
);

CREATE INDEX idx_control_plane_intents_dispatch
  ON control_plane_intents (state, available_at ASC, priority ASC, created_at ASC, intent_id ASC);

CREATE INDEX idx_control_plane_intents_expired_claim
  ON control_plane_intents (state, lease_expires_at ASC)
  WHERE state IN ('claimed', 'running');

CREATE INDEX idx_control_plane_intents_owner
  ON control_plane_intents (owner_kind, owner_ref, created_at ASC);

CREATE TABLE pending_task_compile_submissions (
  id TEXT PRIMARY KEY CHECK (id = 'current'),
  workflow_ref TEXT NOT NULL UNIQUE,
  accepted_activity_ref TEXT NOT NULL,
  requested_at TEXT NOT NULL,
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

CREATE TRIGGER pending_task_compile_submissions_immutable
BEFORE UPDATE ON pending_task_compile_submissions
BEGIN
  SELECT RAISE(ABORT, 'pending Task Compile submission is immutable');
END;

ALTER TABLE scratchpad_source_state
  ADD COLUMN in_flight_intent_id TEXT REFERENCES control_plane_intents(intent_id);
