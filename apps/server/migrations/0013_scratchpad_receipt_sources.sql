CREATE TABLE IF NOT EXISTS scratchpad_source_refs (
  scratchpad_id TEXT NOT NULL DEFAULT 'current' CHECK (scratchpad_id = 'current'),
  message_id TEXT NOT NULL,
  source_scope TEXT NOT NULL CHECK (source_scope IN ('main_chat', 'clarification_round')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (scratchpad_id, message_id),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_scratchpad_source_refs_created_at
  ON scratchpad_source_refs (scratchpad_id, created_at ASC, message_id ASC);

CREATE TABLE IF NOT EXISTS scratchpad_receipt_sources (
  workflow_ref TEXT NOT NULL,
  message_id TEXT NOT NULL,
  source_scope TEXT NOT NULL CHECK (source_scope IN ('main_chat', 'clarification_round')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (workflow_ref, message_id),
  FOREIGN KEY (workflow_ref) REFERENCES scratchpad_receipts(workflow_ref) ON DELETE CASCADE,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_scratchpad_receipt_sources_created_at
  ON scratchpad_receipt_sources (workflow_ref, created_at ASC, message_id ASC);
