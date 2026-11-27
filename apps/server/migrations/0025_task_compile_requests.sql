-- Identity / closure evidence only. Pending inputs, clarification and receipts
-- remain authoritative; this table does not schedule or replay work.
CREATE TABLE task_compile_requests (
  workflow_ref TEXT PRIMARY KEY,
  accepted_activity_ref TEXT NOT NULL,
  current_activity_ref TEXT NOT NULL,
  created_at TEXT NOT NULL,
  failure_code TEXT CHECK (failure_code IN ('task_compile_failed', 'scratchpad_empty_after_refresh')),
  closed_at TEXT,
  CHECK ((failure_code IS NULL) = (closed_at IS NULL))
);

CREATE TABLE task_compile_request_commands (
  command_id TEXT PRIMARY KEY REFERENCES command_idempotency_records(command_id),
  workflow_ref TEXT NOT NULL REFERENCES task_compile_requests(workflow_ref)
);

CREATE INDEX idx_task_compile_requests_latest ON task_compile_requests(created_at DESC);

-- Only live submissions have provable identity at migration time. Do not infer
-- failed historical requests from missing contexts or unrelated activities.
INSERT INTO task_compile_requests
  (workflow_ref, accepted_activity_ref, current_activity_ref, created_at)
SELECT workflow_ref, accepted_activity_ref, accepted_activity_ref, requested_at
FROM pending_task_compile_submissions;
INSERT OR IGNORE INTO task_compile_requests
  (workflow_ref, accepted_activity_ref, current_activity_ref, created_at)
SELECT workflow_ref, captured_by_activity_ref, captured_by_activity_ref, submitted_at
FROM active_task_compile_context;

-- Read requirement evidence, not an authorization/token mirror. Several model
-- invocations may encounter the same Integration-owned authorization request.
CREATE TABLE external_reference_access_requirements (
  invocation_ref TEXT NOT NULL,
  request_ref TEXT NOT NULL,
  activity_ref TEXT,
  authorization_ref TEXT NOT NULL,
  profile TEXT NOT NULL CHECK (profile IN ('docx', 'wiki_docx', 'drive_file')),
  observed_at TEXT NOT NULL,
  PRIMARY KEY (invocation_ref, request_ref)
);
CREATE INDEX idx_external_reference_requirements_activity
  ON external_reference_access_requirements(activity_ref);

CREATE TABLE chat_request_invocations (
  message_id TEXT NOT NULL REFERENCES chat_requests(trigger_message_id),
  attempt_ref TEXT NOT NULL,
  invocation_ref TEXT NOT NULL,
  PRIMARY KEY (message_id, attempt_ref)
);
