-- Provider classification gained four values after migration 0027. A rejected
-- failure write must never retain an active Task Compile admission.
CREATE TABLE task_compile_requests_v3 (
  workflow_ref TEXT PRIMARY KEY,
  accepted_activity_ref TEXT NOT NULL,
  current_activity_ref TEXT NOT NULL,
  created_at TEXT NOT NULL,
  failure_code TEXT CHECK (failure_code IN (
    'task_compile_failed', 'scratchpad_empty_after_refresh',
    'provider_not_configured', 'provider_auth_invalid',
    'provider_quota_or_billing_required', 'provider_rate_limited',
    'provider_model_unavailable', 'provider_network_error',
    'provider_timeout', 'provider_output_invalid', 'provider_lifecycle_failed',
    'provider_service_unavailable', 'provider_response_refused',
    'provider_request_rejected', 'provider_request_too_large'
  )),
  closed_at TEXT,
  CHECK ((failure_code IS NULL) = (closed_at IS NULL))
);
INSERT INTO task_compile_requests_v3 SELECT * FROM task_compile_requests;
CREATE TABLE task_compile_request_commands_v3 (
  command_id TEXT PRIMARY KEY REFERENCES command_idempotency_records(command_id),
  workflow_ref TEXT NOT NULL REFERENCES task_compile_requests_v3(workflow_ref)
);
INSERT INTO task_compile_request_commands_v3 SELECT * FROM task_compile_request_commands;
DROP TABLE task_compile_request_commands;
DROP TABLE task_compile_requests;
ALTER TABLE task_compile_requests_v3 RENAME TO task_compile_requests;
ALTER TABLE task_compile_request_commands_v3 RENAME TO task_compile_request_commands;
CREATE INDEX idx_task_compile_requests_latest ON task_compile_requests(created_at DESC);

-- Bounded, allowlisted facts only; no provider body, prompt, credentials or files.
CREATE TABLE procedure_failure_diagnostics (
  activity_ref TEXT PRIMARY KEY,
  workflow_ref TEXT NOT NULL,
  workflow_kind TEXT NOT NULL,
  facts_json TEXT NOT NULL CHECK (json_valid(facts_json) AND length(facts_json) <= 8192),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_procedure_failure_workflow ON procedure_failure_diagnostics(workflow_ref, created_at);

CREATE TABLE runtime_diagnostic_outbox (
  diagnostic_ref TEXT PRIMARY KEY,
  report_json TEXT NOT NULL CHECK (json_valid(report_json) AND length(report_json) <= 8192),
  created_at TEXT NOT NULL
);
