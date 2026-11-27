CREATE TABLE chat_requests (
  enqueue_order INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_message_id TEXT NOT NULL UNIQUE REFERENCES messages(id),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  phase TEXT NOT NULL CHECK (phase IN ('queue', 'workspace_wait', 'answer', 'settled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  attempt_ref TEXT,
  response_message_id TEXT UNIQUE REFERENCES messages(id),
  failure_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (status = 'queued' AND phase = 'queue' AND failure_json IS NULL AND response_message_id IS NULL) OR
    (status = 'running' AND phase IN ('workspace_wait', 'answer') AND attempt_ref IS NOT NULL AND failure_json IS NULL AND response_message_id IS NULL) OR
    (status = 'succeeded' AND phase = 'settled' AND response_message_id IS NOT NULL AND failure_json IS NULL) OR
    (status = 'failed' AND phase = 'settled' AND failure_json IS NOT NULL)
  )
);
CREATE INDEX chat_requests_pending ON chat_requests(status, enqueue_order);
