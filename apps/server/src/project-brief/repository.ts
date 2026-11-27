import type { ActivityRef, WorkflowInvocationRef } from "@tutti/shared/ids";

import type { SqliteDatabase } from "../store/index.js";

import {
  projectBriefSourceFingerprints,
} from "./source.js";
import type {
  ProjectBriefProjection,
  ProjectBriefRecord,
  ProjectBriefSourceDocument,
  ProjectBriefSourceDocumentFingerprint,
  UpsertProjectBriefInput,
} from "./types.js";

type ProjectBriefRow = {
  product_summary: string;
  tech_summary: string;
  structure_summary: string;
  principles_summary: string;
  source_docs_json: string;
  updated_by_activity_ref: string | null;
  updated_by_workflow_ref: string | null;
  updated_at: string;
};

function parseJson<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

function stringifyJson(value: unknown): string {
  return JSON.stringify(value);
}

function nowIso(now: (() => Date) | undefined): string {
  return (now ?? (() => new Date()))().toISOString();
}

function sourceDocsEqual(
  left: ProjectBriefSourceDocumentFingerprint[],
  right: ProjectBriefSourceDocumentFingerprint[],
): boolean {
  return stringifyJson(left) === stringifyJson(right);
}

function mapProjectBriefRow(row: ProjectBriefRow): ProjectBriefRecord {
  const record: ProjectBriefRecord = {
    product_summary: row.product_summary,
    tech_summary: row.tech_summary,
    structure_summary: row.structure_summary,
    principles_summary: row.principles_summary,
    source_docs: parseJson<ProjectBriefSourceDocumentFingerprint[]>(row.source_docs_json, []),
    updated_at: row.updated_at,
  };
  if (row.updated_by_activity_ref !== null) {
    record.updated_by_activity_ref = row.updated_by_activity_ref as ActivityRef;
  }
  if (row.updated_by_workflow_ref !== null) {
    record.updated_by_workflow_ref = row.updated_by_workflow_ref as WorkflowInvocationRef;
  }

  return record;
}

export function readProjectBriefProjection(
  db: SqliteDatabase,
  currentSources?: ProjectBriefSourceDocument[],
): ProjectBriefProjection {
  const row = db
    .prepare<[], ProjectBriefRow>(
      `
        SELECT
          product_summary,
          tech_summary,
          structure_summary,
          principles_summary,
          source_docs_json,
          updated_by_activity_ref,
          updated_by_workflow_ref,
          updated_at
        FROM project_brief
        WHERE id = 'current'
      `,
    )
    .get();
  if (row === undefined) {
    return {
      id: "current",
      state: "missing",
    };
  }

  const record = mapProjectBriefRow(row);
  const state =
    currentSources !== undefined &&
    !sourceDocsEqual(record.source_docs, projectBriefSourceFingerprints(currentSources))
      ? "stale"
      : "ready";

  return {
    id: "current",
    state,
    ...record,
  };
}

export function upsertProjectBriefProjection(
  db: SqliteDatabase,
  input: UpsertProjectBriefInput,
): ProjectBriefProjection {
  const updatedAt = nowIso(input.now);
  const sourceDocs = projectBriefSourceFingerprints(input.source_docs);
  db.prepare<
    [
      string,
      string,
      string,
      string,
      string,
      string | null,
      string | null,
      string,
    ],
    never
  >(
    `
      INSERT INTO project_brief (
        id,
        product_summary,
        tech_summary,
        structure_summary,
        principles_summary,
        source_docs_json,
        updated_by_activity_ref,
        updated_by_workflow_ref,
        updated_at
      )
      VALUES ('current', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        product_summary = excluded.product_summary,
        tech_summary = excluded.tech_summary,
        structure_summary = excluded.structure_summary,
        principles_summary = excluded.principles_summary,
        source_docs_json = excluded.source_docs_json,
        updated_by_activity_ref = excluded.updated_by_activity_ref,
        updated_by_workflow_ref = excluded.updated_by_workflow_ref,
        updated_at = excluded.updated_at
    `,
  ).run(
    input.product_summary,
    input.tech_summary,
    input.structure_summary,
    input.principles_summary,
    stringifyJson(sourceDocs),
    input.updated_by_activity_ref ?? null,
    input.updated_by_workflow_ref ?? null,
    updatedAt,
  );

  return readProjectBriefProjection(db, input.source_docs);
}
