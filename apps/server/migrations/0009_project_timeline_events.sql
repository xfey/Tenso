CREATE TABLE IF NOT EXISTS project_timeline_events (
  id TEXT PRIMARY KEY,
  event_kind TEXT NOT NULL CHECK (
    event_kind IN ('context_sync', 'reference_summary', 'promotion_reconcile')
  ),
  status TEXT NOT NULL CHECK (
    status IN ('running', 'completed', 'failed', 'needs_human', 'skipped')
  ),
  summary TEXT,
  activity_ref TEXT,
  workflow_ref TEXT,
  task_id TEXT,
  commit_oid TEXT,
  meta_json TEXT NOT NULL DEFAULT '[]' CHECK (
    json_valid(meta_json) AND json_type(meta_json) = 'array'
  ),
  occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_project_timeline_events_order
  ON project_timeline_events (occurred_at, id);

CREATE INDEX IF NOT EXISTS idx_project_timeline_events_activity_ref
  ON project_timeline_events (activity_ref, occurred_at, id)
  WHERE activity_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_project_timeline_events_workflow_ref
  ON project_timeline_events (workflow_ref, occurred_at, id)
  WHERE workflow_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_project_timeline_events_task_id
  ON project_timeline_events (task_id, occurred_at, id)
  WHERE task_id IS NOT NULL;
