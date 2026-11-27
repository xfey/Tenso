CREATE TABLE external_reference_reads (
  invocation_ref TEXT NOT NULL,
  activity_ref TEXT,
  source_ref TEXT NOT NULL,
  revision TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  checked_at TEXT NOT NULL,
  PRIMARY KEY (invocation_ref, source_ref)
);
CREATE INDEX external_reference_reads_activity ON external_reference_reads(activity_ref);
