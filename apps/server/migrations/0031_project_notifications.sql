CREATE TABLE project_notification_outbox (
  source_ref TEXT NOT NULL,
  kind TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(source_ref,kind)
);
