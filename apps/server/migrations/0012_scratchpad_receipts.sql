ALTER TABLE scratchpad
  ADD COLUMN state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'submitted'));

ALTER TABLE scratchpad
  ADD COLUMN submitted_by_activity_ref TEXT;

ALTER TABLE scratchpad
  ADD COLUMN submitted_by_workflow_ref TEXT;

ALTER TABLE scratchpad
  ADD COLUMN submitted_at TEXT;

CREATE TABLE IF NOT EXISTS scratchpad_receipts (
  workflow_ref TEXT PRIMARY KEY,
  activity_ref TEXT NOT NULL,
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
  submitted_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scratchpad_receipts_submitted_at
  ON scratchpad_receipts (submitted_at DESC, workflow_ref DESC);
