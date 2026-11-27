ALTER TABLE provider_usage_events
  ADD COLUMN activity_ref TEXT;

ALTER TABLE provider_usage_events
  ADD COLUMN workflow_ref TEXT;

ALTER TABLE provider_usage_events
  ADD COLUMN task_id TEXT;

ALTER TABLE provider_usage_events
  ADD COLUMN run_result_id TEXT;

ALTER TABLE provider_usage_events
  ADD COLUMN run_lineage_kind TEXT CHECK (
    run_lineage_kind IS NULL OR run_lineage_kind IN ('initial', 'continuation', 'retry')
  );

CREATE INDEX IF NOT EXISTS idx_provider_usage_events_activity_ref
  ON provider_usage_events (activity_ref, recorded_at, id)
  WHERE activity_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_provider_usage_events_workflow_ref
  ON provider_usage_events (workflow_ref, recorded_at, id)
  WHERE workflow_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_provider_usage_events_task_id
  ON provider_usage_events (task_id, recorded_at, id)
  WHERE task_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_provider_usage_events_run_result_id
  ON provider_usage_events (run_result_id, recorded_at, id)
  WHERE run_result_id IS NOT NULL;
