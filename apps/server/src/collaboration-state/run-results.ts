import { Value } from "@sinclair/typebox/value";
import { RuntimeFailureSchema } from "@tutti/shared/schemas/api";
import {
  createRecoverySummaryId,
  type ActivityRef,
  type RecoverySummaryId,
  type TaskId,
} from "@tutti/shared/ids";
import type { RunLineage } from "@tutti/shared/domain";
import type {
  CursorPage,
  ExternalSideEffectSummaryProjection,
  RecoverySummaryProjection,
  RunResultProjection,
} from "@tutti/shared/schemas/api";

import { withHostStoreTransaction, type SqliteDatabase } from "../store/index.js";

import type {
  CursorPageOptions,
  RecordRecoverySummaryInput,
  RecordRecoverySummaryResult,
} from "./types.js";
import type { RecoverySummaryRow, RunResultRow } from "./storage-types.js";
import {
  clampLimit,
  decodeCursor,
  encodeCursor,
  nowIso,
  parseJson,
  stringifyJson,
} from "./serialization.js";
import { readTaskProjection } from "./worklist.js";

export function mapRunResultRow(row: RunResultRow): RunResultProjection {
  const runLineage = parseJson<RunLineage>(row.run_lineage_json, {
    attempt: 1,
    kind: "initial",
  });
  const result = parseJson<Record<string, unknown>>(row.result_json, {});
  const base = {
    id: row.id,
    activity_ref: row.activity_ref,
    task_id: row.task_id,
    run_lineage: runLineage,
    summary: "",
    created_at: row.created_at,
    ...(Value.Check(RuntimeFailureSchema, result.failure) ? { failure: result.failure } : {}),
  };

  if (row.result_kind === "needs_human") {
    return {
      ...base,
      result_kind: "needs_human",
      summary: typeof result.summary === "string" ? result.summary : "",
      clarification_thread_ref:
        typeof result.clarification_thread_ref === "string" ? result.clarification_thread_ref : "",
    };
  }

  if (row.result_kind === "failed") {
    return {
      ...base,
      result_kind: "failed",
      summary: typeof result.summary === "string" ? result.summary : "",
      error_code: typeof result.error_code === "string" ? result.error_code : "unknown",
      retryable: typeof result.retryable === "boolean" ? result.retryable : false,
      ...(result.retry_action === "retryable" || result.retry_action === "retried"
        ? { retry_action: result.retry_action }
        : {}),
    };
  }

  const projection: RunResultProjection = {
    ...base,
    result_kind: "finished",
    outcome: result.outcome === "failed" ? "failed" : "completed",
    summary: typeof result.summary === "string" ? result.summary : "",
    ...(typeof result.user_note_candidate === "string"
      ? { user_note_candidate: result.user_note_candidate }
      : {}),
    checks: result.checks === "failed" || result.checks === "skipped" ? result.checks : "passed",
    docs:
      result.docs === "checked_no_change" ||
      result.docs === "not_checked" ||
      result.docs === "sync_deferred"
        ? result.docs
        : "updated",
  };
  if (
    projection.checks === "skipped" &&
    (result.skip_reason_code === "no_validation_command_found" ||
      result.skip_reason_code === "project_has_no_test_setup" ||
      result.skip_reason_code === "validation_not_applicable" ||
      result.skip_reason_code === "command_prerequisite_missing" ||
      result.skip_reason_code === "command_requires_external_service" ||
      result.skip_reason_code === "command_requires_secret" ||
      result.skip_reason_code === "command_requires_interactive_input" ||
      result.skip_reason_code === "command_too_expensive_for_mvp" ||
      result.skip_reason_code === "unsafe_command_blocked" ||
      result.skip_reason_code === "known_failing_baseline")
  ) {
    projection.skip_reason_code = result.skip_reason_code;
  }
  if (typeof result.skip_reason_summary === "string") {
    projection.skip_reason_summary = result.skip_reason_summary;
  }
  if (Array.isArray(result.external_side_effects)) {
    projection.external_side_effects =
      result.external_side_effects as ExternalSideEffectSummaryProjection[];
  }
  if (result.retry_action === "retryable" || result.retry_action === "retried") {
    projection.retry_action = result.retry_action;
  }

  return projection;
}

export function readRunResultProjectionByActivityRef(
  db: SqliteDatabase,
  activityRef: ActivityRef,
): RunResultProjection | null {
  const row = db
    .prepare<[ActivityRef], RunResultRow>(
      `
        SELECT *
        FROM run_results
        WHERE activity_ref = ?
      `,
    )
    .get(activityRef);

  return row === undefined ? null : mapRunResultRow(row);
}

export function readTaskRunResultsPage(
  db: SqliteDatabase,
  taskId: TaskId,
  options: CursorPageOptions = {},
): CursorPage<RunResultProjection> | null {
  if (readTaskProjection(db, taskId) === null) {
    return null;
  }

  const limit = clampLimit(options.limit);
  const cursor = decodeCursor(options.cursor);
  const rows =
    cursor === null
      ? db
          .prepare<[TaskId, number], RunResultRow>(
            `
              SELECT *
              FROM run_results
              WHERE task_id = ?
              ORDER BY created_at DESC, id DESC
              LIMIT ?
            `,
          )
          .all(taskId, limit + 1)
      : db
          .prepare<[TaskId, string, string, string, number], RunResultRow>(
            `
              SELECT *
              FROM run_results
              WHERE task_id = ?
                AND (created_at < ? OR (created_at = ? AND id < ?))
              ORDER BY created_at DESC, id DESC
              LIMIT ?
            `,
          )
          .all(taskId, cursor.created_at, cursor.created_at, cursor.id, limit + 1);
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map(mapRunResultRow);
  const last = items.at(-1);

  const page: CursorPage<RunResultProjection>["page"] = {
    has_more: hasMore,
    limit,
  };
  if (hasMore && last !== undefined) {
    page.next_cursor = encodeCursor({ created_at: last.created_at, id: last.id });
  }

  return { items, page };
}

function mapRecoverySummaryRow(row: RecoverySummaryRow): RecoverySummaryProjection {
  const affectedActivities = parseJson<ActivityRef[]>(row.affected_activities_json, []);

  return {
    recovery_summary_id: row.id,
    summary: row.summary,
    affected_activities: affectedActivities,
    affected_activity_count: affectedActivities.length,
    created_at: row.created_at,
  };
}

export function recordRecoverySummary(
  db: SqliteDatabase,
  input: RecordRecoverySummaryInput,
): RecordRecoverySummaryResult {
  return withHostStoreTransaction(db, (tx) => {
    const createdAt = nowIso(input.now);
    const recoverySummaryId = createRecoverySummaryId();

    tx.prepare<[RecoverySummaryId, string, string, string], never>(
      `
        INSERT INTO recovery_summaries (
          id,
          affected_activities_json,
          summary,
          created_at
        )
        VALUES (?, ?, ?, ?)
      `,
    ).run(recoverySummaryId, stringifyJson(input.affected_activities), input.summary, createdAt);

    const row = tx
      .prepare<[RecoverySummaryId], RecoverySummaryRow>(
        `
          SELECT *
          FROM recovery_summaries
          WHERE id = ?
        `,
      )
      .get(recoverySummaryId);
    if (row === undefined) {
      throw new Error("Recovery summary transaction did not produce a readable projection");
    }

    return {
      recovery_summary: mapRecoverySummaryRow(row),
    };
  });
}

export function readRecoverySummariesPage(
  db: SqliteDatabase,
  options: CursorPageOptions = {},
): CursorPage<RecoverySummaryProjection> {
  const limit = clampLimit(options.limit);
  const cursor = decodeCursor(options.cursor);
  const rows =
    cursor === null
      ? db
          .prepare<[number], RecoverySummaryRow>(
            `
              SELECT *
              FROM recovery_summaries
              ORDER BY created_at DESC, id DESC
              LIMIT ?
            `,
          )
          .all(limit + 1)
      : db
          .prepare<[string, string, string, number], RecoverySummaryRow>(
            `
              SELECT *
              FROM recovery_summaries
              WHERE created_at < ? OR (created_at = ? AND id < ?)
              ORDER BY created_at DESC, id DESC
              LIMIT ?
            `,
          )
          .all(cursor.created_at, cursor.created_at, cursor.id, limit + 1);
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map(mapRecoverySummaryRow);
  const last = items.at(-1);

  const page: CursorPage<RecoverySummaryProjection>["page"] = {
    has_more: hasMore,
    limit,
  };
  if (hasMore && last !== undefined) {
    page.next_cursor = encodeCursor({
      created_at: last.created_at,
      id: last.recovery_summary_id,
    });
  }

  return { items, page };
}

export function readRecoverySummaryProjection(
  db: SqliteDatabase,
  recoverySummaryId: RecoverySummaryId,
): RecoverySummaryProjection | null {
  const row = db
    .prepare<[RecoverySummaryId], RecoverySummaryRow>(
      `
        SELECT *
        FROM recovery_summaries
        WHERE id = ?
      `,
    )
    .get(recoverySummaryId);

  return row === undefined ? null : mapRecoverySummaryRow(row);
}
