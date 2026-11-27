CREATE TABLE platform_outbound_intents (
  intent_ref TEXT PRIMARY KEY CHECK (intent_ref GLOB 'idem_*'),
  platform TEXT NOT NULL CHECK (platform = 'feishu'),
  installation_ref TEXT NOT NULL,
  binding_ref TEXT NOT NULL,
  trigger_message_id TEXT NOT NULL,
  canonical_message_id TEXT NOT NULL UNIQUE,
  disposition TEXT NOT NULL CHECK (
    disposition IN ('pending', 'sending', 'retry_wait', 'handed_off', 'terminal')
  ),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  delivery_ref TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  handed_off_at TEXT,
  FOREIGN KEY (trigger_message_id) REFERENCES messages(id) ON DELETE RESTRICT,
  FOREIGN KEY (canonical_message_id) REFERENCES messages(id) ON DELETE RESTRICT,
  CHECK (
    (disposition = 'handed_off' AND delivery_ref IS NOT NULL AND handed_off_at IS NOT NULL)
    OR disposition != 'handed_off'
  )
);

CREATE INDEX platform_outbound_intents_due
  ON platform_outbound_intents (disposition, next_attempt_at, created_at, intent_ref);

CREATE INDEX platform_outbound_intents_trigger
  ON platform_outbound_intents (trigger_message_id, created_at, intent_ref);
