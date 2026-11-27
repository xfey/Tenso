CREATE TABLE communication_language_state (
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('project', 'scratchpad', 'workflow', 'task')),
  owner_ref TEXT NOT NULL CHECK (length(owner_ref) BETWEEN 1 AND 128),
  locale TEXT NOT NULL CHECK (length(locale) BETWEEN 2 AND 20),
  preference TEXT NOT NULL CHECK (preference IN ('auto', 'fixed')),
  basis TEXT NOT NULL CHECK (basis IN ('discussion', 'explicit', 'inherited', 'default')),
  policy_version INTEGER NOT NULL CHECK (policy_version = 1),
  activity_ref TEXT,
  source_message_id TEXT,
  source_created_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_kind, owner_ref),
  CHECK ((source_message_id IS NULL) = (source_created_at IS NULL))
);
