CREATE TABLE IF NOT EXISTS project_brief (
  id TEXT PRIMARY KEY CHECK (id = 'current'),
  product_summary TEXT NOT NULL,
  tech_summary TEXT NOT NULL,
  structure_summary TEXT NOT NULL,
  principles_summary TEXT NOT NULL,
  source_docs_json TEXT NOT NULL CHECK (
    json_valid(source_docs_json) AND json_type(source_docs_json) = 'array'
  ),
  updated_by_activity_ref TEXT,
  updated_by_workflow_ref TEXT,
  updated_at TEXT NOT NULL
);
