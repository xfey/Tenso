CREATE TABLE external_source_mappings (
  platform TEXT NOT NULL,
  installation_ref TEXT NOT NULL,
  conversation_ref TEXT NOT NULL,
  thread_ref TEXT,
  parent_message_ref TEXT,
  external_message_ref TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  binding_ref TEXT NOT NULL,
  receipt_key TEXT NOT NULL UNIQUE,
  external_subject_ref TEXT NOT NULL,
  author_account_ref TEXT NOT NULL,
  author_display_name TEXT NOT NULL,
  external_created_at TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  initial_revision_ref TEXT NOT NULL,
  initial_observed_at TEXT NOT NULL,
  content_sha256 TEXT NOT NULL CHECK (
    content_sha256 GLOB 'sha256:[0-9a-f]*' AND length(content_sha256) = 71
  ),
  adapter_version TEXT NOT NULL,
  latest_revision_ref TEXT NOT NULL,
  latest_external_updated_at TEXT NOT NULL,
  external_deleted_at TEXT,
  PRIMARY KEY (platform, installation_ref, external_message_ref),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE RESTRICT
);

CREATE INDEX external_source_mappings_conversation_order
  ON external_source_mappings (
    platform,
    installation_ref,
    conversation_ref,
    accepted_at,
    message_id
  );

CREATE TABLE external_source_revision_observations (
  platform TEXT NOT NULL,
  installation_ref TEXT NOT NULL,
  external_message_ref TEXT NOT NULL,
  revision_ref TEXT NOT NULL,
  observation_kind TEXT NOT NULL CHECK (
    observation_kind IN ('created', 'edited', 'deleted')
  ),
  content_sha256 TEXT CHECK (
    content_sha256 IS NULL
    OR (content_sha256 GLOB 'sha256:[0-9a-f]*' AND length(content_sha256) = 71)
  ),
  external_updated_at TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  adapter_version TEXT NOT NULL,
  PRIMARY KEY (
    platform,
    installation_ref,
    external_message_ref,
    revision_ref
  ),
  FOREIGN KEY (platform, installation_ref, external_message_ref)
    REFERENCES external_source_mappings (
      platform,
      installation_ref,
      external_message_ref
    )
    ON DELETE RESTRICT,
  CHECK (observation_kind != 'created' OR content_sha256 IS NOT NULL)
);

CREATE INDEX external_source_revision_observations_order
  ON external_source_revision_observations (
    platform,
    installation_ref,
    external_message_ref,
    external_updated_at,
    revision_ref
  );

CREATE TRIGGER external_source_mapping_identity_immutable
BEFORE UPDATE OF
  platform,
  installation_ref,
  conversation_ref,
  thread_ref,
  parent_message_ref,
  external_message_ref,
  message_id,
  binding_ref,
  receipt_key,
  external_subject_ref,
  author_account_ref,
  author_display_name,
  external_created_at,
  accepted_at,
  initial_revision_ref,
  initial_observed_at,
  content_sha256,
  adapter_version
ON external_source_mappings
BEGIN
  SELECT RAISE(ABORT, 'external source mapping evidence is immutable');
END;

CREATE TRIGGER external_source_mapping_no_delete
BEFORE DELETE ON external_source_mappings
BEGIN
  SELECT RAISE(ABORT, 'external source mapping evidence is immutable');
END;

CREATE TRIGGER external_source_revision_observation_no_update
BEFORE UPDATE ON external_source_revision_observations
BEGIN
  SELECT RAISE(ABORT, 'external source revision observations are append-only');
END;

CREATE TRIGGER external_source_revision_observation_no_delete
BEFORE DELETE ON external_source_revision_observations
BEGIN
  SELECT RAISE(ABORT, 'external source revision observations are append-only');
END;

CREATE TRIGGER external_source_message_evidence_immutable
BEFORE UPDATE OF
  scope_kind,
  clarification_round_id,
  author_kind,
  author_ref,
  author_display_name,
  author_avatar_json,
  message_kind,
  body,
  refs_json,
  created_at
ON messages
WHEN EXISTS (
  SELECT 1
  FROM external_source_mappings
  WHERE external_source_mappings.message_id = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'external source message evidence is immutable');
END;
