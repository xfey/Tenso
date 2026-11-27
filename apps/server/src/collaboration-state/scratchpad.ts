import type { WorkflowInvocationRef } from "@tutti/shared/ids";
import type { ScratchpadProjection, ScratchpadReceiptProjection } from "@tutti/shared/schemas/api";

import type { SqliteDatabase } from "../store/index.js";

import type {
  ScratchpadReceiptRow,
  ScratchpadRow,
  ScratchpadSourceRefRow,
} from "./storage-types.js";
import type {
  ScratchpadSnapshotInput,
  ScratchpadSourceRefInput,
} from "./types.js";
import { nowIso, parseJson, stringifyJson } from "./serialization.js";
import { readCompiledTaskSummariesByWorkflowRef } from "./worklist.js";

const SCRATCHPAD_RECEIPT_LIMIT = 100;

function normalizeSourceRefs(sourceRefs: ScratchpadSourceRefInput[] = []): ScratchpadSourceRefInput[] {
  const byMessageId = new Map<string, ScratchpadSourceRefInput>();
  for (const sourceRef of sourceRefs) {
    if (sourceRef.message_id.trim() === "" || sourceRef.created_at.trim() === "") {
      continue;
    }
    byMessageId.set(sourceRef.message_id, sourceRef);
  }

  return [...byMessageId.values()].sort((left, right) => {
    const timeOrder = left.created_at.localeCompare(right.created_at);
    return timeOrder === 0 ? left.message_id.localeCompare(right.message_id) : timeOrder;
  });
}

function replaceCurrentScratchpadSourceRefs(
  db: SqliteDatabase,
  sourceRefs: ScratchpadSourceRefInput[] | undefined,
): void {
  db.prepare<[], never>("DELETE FROM scratchpad_source_refs WHERE scratchpad_id = 'current'").run();
  const normalized = normalizeSourceRefs(sourceRefs);
  if (normalized.length === 0) {
    return;
  }

  const insert = db.prepare<[string, string, string], never>(
    `
      INSERT INTO scratchpad_source_refs (
        scratchpad_id,
        message_id,
        source_scope,
        created_at
      )
      VALUES ('current', ?, ?, ?)
    `,
  );
  for (const sourceRef of normalized) {
    insert.run(sourceRef.message_id, sourceRef.source_scope, sourceRef.created_at);
  }
}

export function createEmptyScratchpadProjection(): ScratchpadProjection {
  return {
    id: "current",
    state: "empty",
    topic: "",
    background_summary: "",
    current_consensus: [],
    open_questions: [],
    task_changes: [],
    receipts: [],
  };
}

function readScratchpadReceipts(db: SqliteDatabase): ScratchpadReceiptProjection[] {
  const rows = db
    .prepare<[], ScratchpadReceiptRow>(
      `
        SELECT
          workflow_ref,
          activity_ref,
          topic,
          background_summary,
          current_consensus_json,
          open_questions_json,
          task_changes_json,
          submitted_at
        FROM scratchpad_receipts
        ORDER BY submitted_at DESC, workflow_ref DESC
        LIMIT ${SCRATCHPAD_RECEIPT_LIMIT}
      `,
    )
    .all();

  return rows.map((row) => {
    const compiledTasks = readCompiledTaskSummariesByWorkflowRef(
      db,
      row.workflow_ref as WorkflowInvocationRef,
    );
    return {
      workflow_ref: row.workflow_ref,
      activity_ref: row.activity_ref,
      topic: row.topic,
      background_summary: row.background_summary,
      current_consensus: parseJson(row.current_consensus_json, []),
      open_questions: parseJson(row.open_questions_json, []),
      task_changes: parseJson(row.task_changes_json, []),
      submitted_at: row.submitted_at,
      ...(compiledTasks.length === 0 ? {} : { compiled_tasks: compiledTasks }),
    };
  });
}

export function upsertScratchpadProjection(
  db: SqliteDatabase,
  input: ScratchpadSnapshotInput,
): ScratchpadProjection {
  const updatedAt = nowIso(input.now);
  db.prepare<[string, string, string, string, string, string | null, string], never>(
    `
      INSERT INTO scratchpad (
        id,
        topic,
        background_summary,
        current_consensus_json,
        open_questions_json,
        task_changes_json,
        updated_by_activity_ref,
        updated_at
      )
      VALUES (
        'current',
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?
      )
      ON CONFLICT(id) DO UPDATE SET
        state = 'ready',
        topic = excluded.topic,
        background_summary = excluded.background_summary,
        current_consensus_json = excluded.current_consensus_json,
        open_questions_json = excluded.open_questions_json,
        task_changes_json = excluded.task_changes_json,
        updated_by_activity_ref = excluded.updated_by_activity_ref,
        updated_at = excluded.updated_at,
        submitted_by_activity_ref = NULL,
        submitted_by_workflow_ref = NULL,
        submitted_at = NULL
    `,
  ).run(
    input.topic,
    input.background_summary,
    stringifyJson(input.current_consensus),
    stringifyJson(input.open_questions),
    stringifyJson(input.task_changes),
    input.updated_by_activity_ref ?? null,
    updatedAt,
  );
  replaceCurrentScratchpadSourceRefs(db, input.source_refs);

  return readScratchpadProjection(db);
}

export function readScratchpadProjection(db: SqliteDatabase): ScratchpadProjection {
  const receipts = readScratchpadReceipts(db);
  const row = db
    .prepare<[], ScratchpadRow>(
      `
        SELECT
          state,
          topic,
          background_summary,
          current_consensus_json,
          open_questions_json,
          task_changes_json,
          updated_by_activity_ref,
          updated_at,
          submitted_by_activity_ref,
          submitted_by_workflow_ref,
          submitted_at
        FROM scratchpad
        WHERE id = 'current'
      `,
    )
    .get();
  if (row === undefined) {
    return {
      ...createEmptyScratchpadProjection(),
      receipts,
    };
  }

  const scratchpad: ScratchpadProjection = {
    id: "current",
    state: row.state,
    topic: row.topic,
    background_summary: row.background_summary,
    current_consensus: parseJson(row.current_consensus_json, []),
    open_questions: parseJson(row.open_questions_json, []),
    task_changes: parseJson(row.task_changes_json, []),
    updated_at: row.updated_at,
    receipts,
  };
  if (row.updated_by_activity_ref !== null) {
    scratchpad.updated_by_activity_ref = row.updated_by_activity_ref;
  }
  if (row.submitted_by_activity_ref !== null) {
    scratchpad.submitted_by_activity_ref = row.submitted_by_activity_ref;
  }
  if (row.submitted_by_workflow_ref !== null) {
    scratchpad.submitted_by_workflow_ref = row.submitted_by_workflow_ref;
  }
  if (row.submitted_at !== null) {
    scratchpad.submitted_at = row.submitted_at;
  }

  return scratchpad;
}

export function readScratchpadReceiptSourceRefs(
  db: SqliteDatabase,
  workflowRef: string,
): ScratchpadSourceRefRow[] {
  return db
    .prepare<[string], ScratchpadSourceRefRow>(
      `
        SELECT message_id, source_scope, created_at
        FROM scratchpad_receipt_sources
        WHERE workflow_ref = ?
        ORDER BY created_at ASC, message_id ASC
      `,
    )
    .all(workflowRef);
}
