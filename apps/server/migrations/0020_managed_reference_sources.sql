CREATE TABLE managed_reference_sources (
  source_ref TEXT PRIMARY KEY,
  adapter_key TEXT NOT NULL,
  reference_path TEXT NOT NULL UNIQUE,
  accepted_revision_ref TEXT,
  accepted_blob_oid TEXT,
  accepted_content_sha256 TEXT,
  last_operation_ref TEXT,
  last_expected_blob_oid TEXT,
  last_outcome TEXT CHECK (last_outcome IS NULL OR last_outcome IN ('created', 'updated', 'unchanged')),
  pending_operation_ref TEXT,
  pending_revision_ref TEXT,
  pending_content_sha256 TEXT,
  pending_expected_blob_oid TEXT,
  side_effects_pending INTEGER NOT NULL DEFAULT 0 CHECK (side_effects_pending IN (0, 1)),
  last_checked_at TEXT,
  last_accepted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (accepted_revision_ref IS NULL AND accepted_blob_oid IS NULL AND accepted_content_sha256 IS NULL)
    OR
    (accepted_revision_ref IS NOT NULL AND accepted_blob_oid IS NOT NULL AND accepted_content_sha256 IS NOT NULL)
  ),
  CHECK (
    (pending_operation_ref IS NULL AND pending_revision_ref IS NULL AND pending_content_sha256 IS NULL)
    OR
    (pending_operation_ref IS NOT NULL AND pending_revision_ref IS NOT NULL AND pending_content_sha256 IS NOT NULL)
  )
);

CREATE INDEX managed_reference_sources_pending_idx
  ON managed_reference_sources (side_effects_pending, updated_at)
  WHERE side_effects_pending = 1;
