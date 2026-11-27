-- Preserve request identity, command links and terminal evidence while allowing
-- bounded provider failure facts. No provider text, URL or credentials are stored.
CREATE TABLE task_compile_requests_v2 (
  workflow_ref TEXT PRIMARY KEY,
  accepted_activity_ref TEXT NOT NULL,
  current_activity_ref TEXT NOT NULL,
  created_at TEXT NOT NULL,
  failure_code TEXT CHECK (failure_code IN (
    'task_compile_failed', 'scratchpad_empty_after_refresh',
    'provider_not_configured', 'provider_auth_invalid',
    'provider_quota_or_billing_required', 'provider_rate_limited',
    'provider_model_unavailable', 'provider_network_error',
    'provider_timeout', 'provider_output_invalid', 'provider_lifecycle_failed'
  )),
  closed_at TEXT,
  CHECK ((failure_code IS NULL) = (closed_at IS NULL))
);
INSERT INTO task_compile_requests_v2 SELECT * FROM task_compile_requests;
CREATE TABLE task_compile_request_commands_v2 (
  command_id TEXT PRIMARY KEY REFERENCES command_idempotency_records(command_id),
  workflow_ref TEXT NOT NULL REFERENCES task_compile_requests_v2(workflow_ref)
);
INSERT INTO task_compile_request_commands_v2 SELECT * FROM task_compile_request_commands;
DROP TABLE task_compile_request_commands;
DROP TABLE task_compile_requests;
ALTER TABLE task_compile_requests_v2 RENAME TO task_compile_requests;
ALTER TABLE task_compile_request_commands_v2 RENAME TO task_compile_request_commands;
CREATE INDEX idx_task_compile_requests_latest ON task_compile_requests(created_at DESC);
