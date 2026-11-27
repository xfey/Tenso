import type { ActivityRef, MessageId, WorkflowInvocationRef } from "@tutti/shared/ids";

import { withHostStoreTransaction, type SqliteDatabase } from "../store/index.js";

import { readScratchpadProjection } from "./scratchpad.js";
import { readCommunicationLanguage, copyCommunicationLanguage } from "./communication-language.js";
import { readScratchpadSourceState } from "./scratchpad-source-state.js";
import type {
  ActiveTaskCompileContextRow,
  ActiveTaskCompileContextSourceRow,
  PendingTaskCompileSubmissionRow,
} from "./storage-types.js";
import type {
  CaptureTaskCompileContextInput,
  CompleteTaskCompileContextInput,
  RecordTaskCompileSubmissionInput,
  RollbackTaskCompileContextInput,
  ScratchpadContentSnapshot,
  ScratchpadSourceRefInput,
  TaskCompileContextRecord,
  TaskCompileSubmissionRecord,
} from "./types.js";
import { nowIso, stringifyJson } from "./serialization.js";
import {
  registerTaskCompileRequest,
  closeFailedTaskCompileRequest,
} from "./task-compile-requests.js";

function cursorIsAfter(
  left: TaskCompileContextRecord["source_window"]["through"],
  right: TaskCompileContextRecord["source_window"]["through"],
): boolean {
  if (left === undefined) {
    return false;
  }
  if (right === undefined) {
    return true;
  }
  const timeOrder = left.created_at.localeCompare(right.created_at);
  return timeOrder > 0 || (timeOrder === 0 && left.message_id > right.message_id);
}

function parseStringArray(value: string, field: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    throw new Error(`Invalid Task Compile Context ${field} JSON`);
  }

  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) {
    throw new Error(`Invalid Task Compile Context ${field}`);
  }

  return parsed;
}

function readContextRow(db: SqliteDatabase): ActiveTaskCompileContextRow | undefined {
  return db
    .prepare<[], ActiveTaskCompileContextRow>(
      `
        SELECT
          workflow_ref,
          captured_by_activity_ref,
          submitted_at,
          topic,
          background_summary,
          current_consensus_json,
          open_questions_json,
          task_changes_json,
          scratchpad_updated_at,
          source_window_after_created_at,
          source_window_after_message_id,
          source_window_through_created_at,
          source_window_through_message_id
        FROM active_task_compile_context
        WHERE id = 'current'
      `,
    )
    .get();
}

function mapContextRow(
  row: ActiveTaskCompileContextRow,
  sources: ActiveTaskCompileContextSourceRow[],
): TaskCompileContextRecord {
  const sourceWindow: TaskCompileContextRecord["source_window"] = {};
  if (row.source_window_after_created_at !== null && row.source_window_after_message_id !== null) {
    sourceWindow.after = {
      created_at: row.source_window_after_created_at,
      message_id: row.source_window_after_message_id as MessageId,
    };
  }
  if (
    row.source_window_through_created_at !== null &&
    row.source_window_through_message_id !== null
  ) {
    sourceWindow.through = {
      created_at: row.source_window_through_created_at,
      message_id: row.source_window_through_message_id as MessageId,
    };
  }

  return {
    workflow_ref: row.workflow_ref as WorkflowInvocationRef,
    captured_by_activity_ref: row.captured_by_activity_ref as ActivityRef,
    submitted_at: row.submitted_at,
    scratchpad_snapshot: {
      topic: row.topic,
      background_summary: row.background_summary,
      current_consensus: parseStringArray(row.current_consensus_json, "current_consensus"),
      open_questions: parseStringArray(row.open_questions_json, "open_questions"),
      task_changes: parseStringArray(row.task_changes_json, "task_changes"),
    },
    scratchpad_updated_at: row.scratchpad_updated_at,
    source_window: sourceWindow,
    sources: sources.map((source) => ({
      message_id: source.message_id,
      created_at: source.created_at,
    })),
  };
}

function readContextSources(
  db: SqliteDatabase,
  workflowRef: WorkflowInvocationRef,
): ActiveTaskCompileContextSourceRow[] {
  return db
    .prepare<[WorkflowInvocationRef], ActiveTaskCompileContextSourceRow>(
      `
        SELECT workflow_ref, message_id, created_at
        FROM active_task_compile_context_sources
        WHERE workflow_ref = ?
        ORDER BY created_at ASC, message_id ASC
      `,
    )
    .all(workflowRef);
}

function mapTaskCompileSubmissionRow(
  row: PendingTaskCompileSubmissionRow,
): TaskCompileSubmissionRecord {
  const sourceWindow: TaskCompileSubmissionRecord["source_window"] = {};
  if (row.source_window_after_created_at !== null && row.source_window_after_message_id !== null) {
    sourceWindow.after = {
      created_at: row.source_window_after_created_at,
      message_id: row.source_window_after_message_id as MessageId,
    };
  }
  if (
    row.source_window_through_created_at !== null &&
    row.source_window_through_message_id !== null
  ) {
    sourceWindow.through = {
      created_at: row.source_window_through_created_at,
      message_id: row.source_window_through_message_id as MessageId,
    };
  }

  return {
    workflow_ref: row.workflow_ref as WorkflowInvocationRef,
    accepted_activity_ref: row.accepted_activity_ref as ActivityRef,
    requested_at: row.requested_at,
    source_window: sourceWindow,
  };
}

export function readPendingTaskCompileSubmission(
  db: SqliteDatabase,
  workflowRef?: WorkflowInvocationRef,
): TaskCompileSubmissionRecord | null {
  const row = db
    .prepare<[], PendingTaskCompileSubmissionRow>(
      `
        SELECT
          workflow_ref,
          accepted_activity_ref,
          requested_at,
          source_window_after_created_at,
          source_window_after_message_id,
          source_window_through_created_at,
          source_window_through_message_id
        FROM pending_task_compile_submissions
        WHERE id = 'current'
      `,
    )
    .get();
  if (row === undefined || (workflowRef !== undefined && row.workflow_ref !== workflowRef)) {
    return null;
  }

  return mapTaskCompileSubmissionRow(row);
}

export function recordTaskCompileSubmission(
  db: SqliteDatabase,
  input: RecordTaskCompileSubmissionInput,
): TaskCompileSubmissionRecord {
  const existing = readPendingTaskCompileSubmission(db);
  if (existing !== null) {
    if (existing.workflow_ref === input.workflow_ref) {
      return existing;
    }
    throw new Error("A pending Task Compile submission already exists");
  }
  if (readActiveTaskCompileContext(db) !== null) {
    throw new Error("An active Task Compile Context already exists");
  }

  registerTaskCompileRequest(
    db,
    input.workflow_ref,
    input.accepted_activity_ref,
    nowIso(input.now),
  );

  db.prepare<
    [
      WorkflowInvocationRef,
      ActivityRef,
      string,
      string | null,
      MessageId | null,
      string | null,
      MessageId | null,
    ],
    never
  >(
    `
      INSERT INTO pending_task_compile_submissions (
        id,
        workflow_ref,
        accepted_activity_ref,
        requested_at,
        source_window_after_created_at,
        source_window_after_message_id,
        source_window_through_created_at,
        source_window_through_message_id
      )
      VALUES ('current', ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    input.workflow_ref,
    input.accepted_activity_ref,
    nowIso(input.now),
    input.source_window.after?.created_at ?? null,
    input.source_window.after?.message_id ?? null,
    input.source_window.through?.created_at ?? null,
    input.source_window.through?.message_id ?? null,
  );

  const recorded = readPendingTaskCompileSubmission(db, input.workflow_ref);
  if (recorded === null) {
    throw new Error("Failed to record pending Task Compile submission");
  }
  return recorded;
}

export function readActiveTaskCompileContext(
  db: SqliteDatabase,
  workflowRef?: WorkflowInvocationRef,
): TaskCompileContextRecord | null {
  const row = readContextRow(db);
  if (row === undefined || (workflowRef !== undefined && row.workflow_ref !== workflowRef)) {
    return null;
  }

  return mapContextRow(row, readContextSources(db, row.workflow_ref as WorkflowInvocationRef));
}

export function readCurrentScratchpadSourceRefs(
  db: SqliteDatabase,
  through?: { created_at: string; message_id: MessageId },
): ScratchpadSourceRefInput[] {
  const sources = db
    .prepare<[], { message_id: MessageId; created_at: string }>(
      `
        SELECT message_id, created_at
        FROM scratchpad_source_refs
        WHERE scratchpad_id = 'current'
          AND source_scope = 'main_chat'
        ORDER BY created_at ASC, message_id ASC
      `,
    )
    .all()
    .map((source) => ({
      message_id: source.message_id,
      source_scope: "main_chat" as const,
      created_at: source.created_at,
    }));
  if (through === undefined) {
    return sources;
  }
  return sources.filter((source) => {
    const timeOrder = source.created_at.localeCompare(through.created_at);
    return timeOrder < 0 || (timeOrder === 0 && source.message_id <= through.message_id);
  });
}

export function captureTaskCompileContext(
  db: SqliteDatabase,
  input: CaptureTaskCompileContextInput,
): TaskCompileContextRecord {
  return withHostStoreTransaction(db, (tx) => {
    const existing = readActiveTaskCompileContext(tx);
    if (existing !== null) {
      if (existing.workflow_ref === input.workflow_ref) {
        return existing;
      }
      throw new Error("An active Task Compile Context already exists");
    }

    const scratchpad = readScratchpadProjection(tx);
    if (scratchpad.state !== "ready" || scratchpad.updated_at === undefined) {
      throw new Error("A ready Scratchpad is required to capture Task Compile Context");
    }
    const language = readCommunicationLanguage(tx, { kind: "scratchpad", ref: "current" });
    if (language !== null && language.activity_ref === scratchpad.updated_by_activity_ref) {
      copyCommunicationLanguage(tx, {
        from: { kind: "scratchpad", ref: "current" },
        to: { kind: "workflow", ref: input.workflow_ref },
        now: input.now ?? (() => new Date()),
      });
    }

    const sourceState = readScratchpadSourceState(tx);
    const submission = readPendingTaskCompileSubmission(tx, input.workflow_ref);
    const sources = readCurrentScratchpadSourceRefs(tx, submission?.source_window.through);
    const lastSource = sources.at(-1);
    const through =
      submission?.source_window.through ??
      sourceState.refreshed_through_cursor ??
      (lastSource === undefined
        ? undefined
        : { created_at: lastSource.created_at, message_id: lastSource.message_id });
    const after = submission?.source_window.after ?? sourceState.cycle_start_cursor;
    const submittedAt = nowIso(input.now);
    registerTaskCompileRequest(tx, input.workflow_ref, input.captured_by_activity_ref, submittedAt);

    tx.prepare<
      [
        WorkflowInvocationRef,
        ActivityRef,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string | null,
        string | null,
        string | null,
        string | null,
      ],
      never
    >(
      `
        INSERT INTO active_task_compile_context (
          id,
          workflow_ref,
          captured_by_activity_ref,
          submitted_at,
          topic,
          background_summary,
          current_consensus_json,
          open_questions_json,
          task_changes_json,
          scratchpad_updated_at,
          source_window_after_created_at,
          source_window_after_message_id,
          source_window_through_created_at,
          source_window_through_message_id
        )
        VALUES ('current', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      input.workflow_ref,
      input.captured_by_activity_ref,
      submittedAt,
      scratchpad.topic,
      scratchpad.background_summary,
      stringifyJson(scratchpad.current_consensus),
      stringifyJson(scratchpad.open_questions),
      stringifyJson(scratchpad.task_changes),
      scratchpad.updated_at,
      after?.created_at ?? null,
      after?.message_id ?? null,
      through?.created_at ?? null,
      through?.message_id ?? null,
    );

    const insertSource = tx.prepare<[WorkflowInvocationRef, MessageId, string], never>(
      `
        INSERT INTO active_task_compile_context_sources (
          workflow_ref,
          message_id,
          created_at
        )
        VALUES (?, ?, ?)
      `,
    );
    for (const source of sources) {
      insertSource.run(input.workflow_ref, source.message_id, source.created_at);
    }

    if (submission !== null) {
      tx.prepare<[WorkflowInvocationRef], never>(
        "DELETE FROM pending_task_compile_submissions WHERE workflow_ref = ?",
      ).run(input.workflow_ref);
    }

    tx.prepare<[string | null, string | null, string], never>(
      `
        INSERT INTO scratchpad_source_state (
          id,
          cycle_start_cursor_created_at,
          cycle_start_cursor_message_id,
          updated_at
        )
        VALUES ('current', ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          cycle_start_cursor_created_at = excluded.cycle_start_cursor_created_at,
          cycle_start_cursor_message_id = excluded.cycle_start_cursor_message_id,
          updated_at = excluded.updated_at
      `,
    ).run(through?.created_at ?? null, through?.message_id ?? null, submittedAt);

    const captured = readActiveTaskCompileContext(tx, input.workflow_ref);
    if (captured === null) {
      throw new Error("Failed to capture Task Compile Context");
    }
    return captured;
  });
}

export function completeTaskCompileContext(
  db: SqliteDatabase,
  input: CompleteTaskCompileContextInput,
) {
  return withHostStoreTransaction(db, (tx) => {
    const context = readActiveTaskCompileContext(tx, input.workflow_ref);
    if (context === null) {
      throw new Error("Active Task Compile Context is unavailable");
    }
    const completedAt = nowIso(input.now);
    const snapshot = context.scratchpad_snapshot;

    tx.prepare<[string, string, string, string, string, string, string, string], never>(
      `
        INSERT INTO scratchpad_receipts (
          workflow_ref,
          activity_ref,
          topic,
          background_summary,
          current_consensus_json,
          open_questions_json,
          task_changes_json,
          submitted_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      input.workflow_ref,
      input.activity_ref,
      snapshot.topic,
      snapshot.background_summary,
      stringifyJson(snapshot.current_consensus),
      stringifyJson(snapshot.open_questions),
      stringifyJson(snapshot.task_changes),
      context.submitted_at,
    );

    const insertReceiptSource = tx.prepare<[WorkflowInvocationRef, MessageId, string], never>(
      `
        INSERT INTO scratchpad_receipt_sources (
          workflow_ref,
          message_id,
          source_scope,
          created_at
        )
        VALUES (?, ?, 'main_chat', ?)
      `,
    );
    for (const source of context.sources) {
      insertReceiptSource.run(input.workflow_ref, source.message_id, source.created_at);
    }

    tx.prepare<
      [
        ActivityRef,
        WorkflowInvocationRef,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ],
      never
    >(
      `
        UPDATE scratchpad
        SET
          state = 'submitted',
          submitted_by_activity_ref = ?,
          submitted_by_workflow_ref = ?,
          submitted_at = ?,
          updated_at = ?
        WHERE id = 'current'
          AND state = 'ready'
          AND updated_at = ?
          AND topic = ?
          AND background_summary = ?
          AND current_consensus_json = ?
          AND open_questions_json = ?
          AND task_changes_json = ?
      `,
    ).run(
      input.activity_ref,
      input.workflow_ref,
      context.submitted_at,
      completedAt,
      context.scratchpad_updated_at,
      snapshot.topic,
      snapshot.background_summary,
      stringifyJson(snapshot.current_consensus),
      stringifyJson(snapshot.open_questions),
      stringifyJson(snapshot.task_changes),
    );

    tx.prepare<[WorkflowInvocationRef], never>(
      "DELETE FROM active_task_compile_context WHERE workflow_ref = ?",
    ).run(input.workflow_ref);

    return readScratchpadProjection(tx);
  });
}

export function rollbackTaskCompileContext(
  db: SqliteDatabase,
  input: RollbackTaskCompileContextInput,
): boolean {
  return withHostStoreTransaction(db, (tx) => {
    const context = readActiveTaskCompileContext(tx, input.workflow_ref);
    if (context === null) {
      const pending = readPendingTaskCompileSubmission(tx, input.workflow_ref);
      if (pending === null) return false;
      // Before capture the source cursor has not moved: release only this admission.
      closeFailedTaskCompileRequest(tx, input.workflow_ref, nowIso(input.now), input.failure_code);
      tx.prepare("DELETE FROM pending_task_compile_submissions WHERE workflow_ref = ?").run(
        input.workflow_ref,
      );
      return true;
    }
    const rolledBackAt = nowIso(input.now);
    closeFailedTaskCompileRequest(tx, input.workflow_ref, rolledBackAt, input.failure_code);
    const sourceState = readScratchpadSourceState(tx);
    const after = context.source_window.after;
    const through = context.source_window.through;
    const hasBoundaryAfterSourceChanges =
      sourceState.dirty_since !== undefined ||
      sourceState.in_flight !== undefined ||
      cursorIsAfter(sourceState.refreshed_through_cursor, through);
    const dirtySince = hasBoundaryAfterSourceChanges
      ? sourceState.in_flight !== undefined &&
        new Date(rolledBackAt).getTime() <= new Date(sourceState.in_flight.started_at).getTime()
        ? new Date(new Date(sourceState.in_flight.started_at).getTime() + 1).toISOString()
        : rolledBackAt
      : null;
    const restoredThrough = hasBoundaryAfterSourceChanges ? after : through;

    tx.prepare<
      [string | null, string | null, string | null, string | null, string | null, string],
      never
    >(
      `
        INSERT INTO scratchpad_source_state (
          id,
          cycle_start_cursor_created_at,
          cycle_start_cursor_message_id,
          refreshed_through_cursor_created_at,
          refreshed_through_cursor_message_id,
          dirty_since,
          updated_at
        )
        VALUES ('current', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          cycle_start_cursor_created_at = excluded.cycle_start_cursor_created_at,
          cycle_start_cursor_message_id = excluded.cycle_start_cursor_message_id,
          refreshed_through_cursor_created_at = excluded.refreshed_through_cursor_created_at,
          refreshed_through_cursor_message_id = excluded.refreshed_through_cursor_message_id,
          dirty_since = excluded.dirty_since,
          updated_at = excluded.updated_at
      `,
    ).run(
      after?.created_at ?? null,
      after?.message_id ?? null,
      restoredThrough?.created_at ?? null,
      restoredThrough?.message_id ?? null,
      dirtySince,
      rolledBackAt,
    );

    tx.prepare<[WorkflowInvocationRef], never>(
      "DELETE FROM active_task_compile_context WHERE workflow_ref = ?",
    ).run(input.workflow_ref);
    return true;
  });
}

export function taskCompileContextSnapshot(
  context: TaskCompileContextRecord,
): ScratchpadContentSnapshot {
  return {
    topic: context.scratchpad_snapshot.topic,
    background_summary: context.scratchpad_snapshot.background_summary,
    current_consensus: [...context.scratchpad_snapshot.current_consensus],
    open_questions: [...context.scratchpad_snapshot.open_questions],
    task_changes: [...context.scratchpad_snapshot.task_changes],
  };
}
