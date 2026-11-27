CREATE TABLE platform_clarification_projection_cursors (
  round_id TEXT PRIMARY KEY REFERENCES clarification_rounds(id),
  binding_ref TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 0),
  closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1))
);
CREATE INDEX idx_platform_clarification_live ON platform_clarification_projection_cursors(closed);
