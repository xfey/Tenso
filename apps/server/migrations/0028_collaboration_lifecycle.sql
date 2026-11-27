-- Host-owned execution fence; Relay remains the authority for group access.
CREATE TABLE collaboration_lifecycle (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  binding_ref TEXT NOT NULL,
  lifecycle_version INTEGER NOT NULL CHECK (lifecycle_version >= 1),
  connection_state TEXT NOT NULL CHECK (connection_state IN ('active','disabled')),
  tasks_paused INTEGER NOT NULL CHECK (tasks_paused IN (0,1)),
  changed_at TEXT NOT NULL
);
-- A completed Follow-up Check must not be rerun merely because its Run was paused.
CREATE TABLE collaboration_paused_followups (
 round_ref TEXT PRIMARY KEY,
 task_id TEXT NOT NULL,
 thread_id TEXT NOT NULL,
 summary TEXT NOT NULL,
 created_at TEXT NOT NULL
);
