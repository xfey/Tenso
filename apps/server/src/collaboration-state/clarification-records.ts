import type {
  ClarificationRoundRef,
  ClarificationThreadRef,
  MessageId,
  TaskId,
  WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type {
  ActiveClarificationProjection,
  ClarificationRequestPayload,
  ClarificationRoundProjection,
  ClarificationRoundSummaryProjection,
  ClarificationSuccessorRef,
  ClarificationThreadProjection,
  GetClarificationThreadResponse,
} from "@tutti/shared/schemas/api";

import type { SqliteDatabase } from "../store/index.js";

import type { SealedClarificationRoundWithoutSuccessor } from "./types.js";
import type { ClarificationRoundRow, ClarificationThreadRow } from "./storage-types.js";
import { parseJson } from "./serialization.js";
import { readClarificationAnswerRevision } from "./clarification-snapshot.js";

export function mapClarificationThreadRow(
  row: ClarificationThreadRow,
): ClarificationThreadProjection {
  const thread: ClarificationThreadProjection = {
    id: row.id,
    owner:
      row.owner_kind === "task_compile"
        ? {
            kind: "task_compile",
            workflow_ref: row.owner_workflow_ref as WorkflowInvocationRef,
          }
        : {
            kind: "task",
            task_id: row.owner_task_id as TaskId,
          },
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.current_round_id !== null) {
    thread.current_round_id = row.current_round_id;
  }
  if (row.created_from_activity_ref !== null) {
    thread.created_from_activity_ref = row.created_from_activity_ref;
  }
  if (row.closed_reason !== null) {
    thread.closed_reason = row.closed_reason;
  }

  return thread;
}

export function mapClarificationRoundRow(
  row: ClarificationRoundRow,
  db: SqliteDatabase,
): ClarificationRoundProjection {
  const round: ClarificationRoundProjection = {
    id: row.id,
    thread_id: row.clarification_thread_id,
    round_index: row.round_index,
    status: row.status,
    request_payload: parseJson<ClarificationRequestPayload>(row.request_payload_json, {
      summary: "",
      request: "",
    }),
    card_message_id: row.card_message_id,
    opening_message_id: row.opening_message_id,
    answer_revision: readClarificationAnswerRevision(db, row.id),
    successor_status: row.successor_status,
    capabilities: {
      send_message: row.status === "writable",
      submit: row.status === "writable",
    },
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.submitted_at !== null) {
    round.submitted_at = row.submitted_at;
  }
  if (row.submitted_message_refs_json !== null) {
    round.submitted_message_refs = parseJson<MessageId[]>(row.submitted_message_refs_json, []);
  }
  if (row.successor_ref_json !== null) {
    round.successor_ref = parseJson<ClarificationSuccessorRef>(row.successor_ref_json, {
      kind: "chain_closed",
    });
  }

  return round;
}

export function readClarificationThreadRow(
  db: SqliteDatabase,
  threadId: ClarificationThreadRef,
): ClarificationThreadRow | null {
  const row = db
    .prepare<[ClarificationThreadRef], ClarificationThreadRow>(
      `
        SELECT *
        FROM clarification_threads
        WHERE id = ?
      `,
    )
    .get(threadId);

  return row ?? null;
}

export function readClarificationRoundRow(
  db: SqliteDatabase,
  roundId: ClarificationRoundRef,
): ClarificationRoundRow | null {
  const row = db
    .prepare<[ClarificationRoundRef], ClarificationRoundRow>(
      `
        SELECT *
        FROM clarification_rounds
        WHERE id = ?
      `,
    )
    .get(roundId);

  return row ?? null;
}

export function readActiveClarificationProjection(
  db: SqliteDatabase,
): ActiveClarificationProjection {
  const row = db
    .prepare<[], ClarificationThreadRow>(
      `
        SELECT *
        FROM clarification_threads
        WHERE status = 'active'
        ORDER BY created_at ASC, id ASC
        LIMIT 1
      `,
    )
    .get();
  if (row === undefined || row.current_round_id === null) {
    return { state: "none" };
  }

  const round = readClarificationRoundRow(db, row.current_round_id as ClarificationRoundRef);
  if (round === null) {
    return { state: "none" };
  }

  return {
    state: "active",
    thread: mapClarificationThreadRow(row),
    round: mapClarificationRoundRow(round, db),
  };
}

export function readSealedClarificationRoundsWithoutSuccessor(
  db: SqliteDatabase,
): SealedClarificationRoundWithoutSuccessor[] {
  const rows = db
    .prepare<[], ClarificationRoundRow>(
      `
        SELECT *
        FROM clarification_rounds
        WHERE status = 'sealed'
          AND successor_status = 'not_materialized'
        ORDER BY submitted_at ASC, id ASC
      `,
    )
    .all();

  return rows.flatMap((roundRow) => {
    const thread = readClarificationThreadRow(db, roundRow.clarification_thread_id);
    if (thread === null) {
      return [];
    }

    return [
      {
        thread: mapClarificationThreadRow(thread),
        round: mapClarificationRoundRow(roundRow, db),
      },
    ];
  });
}

export function deleteStaleClarificationSubmitReplayHints(db: SqliteDatabase): number {
  const result = db
    .prepare<[], never>(
      `
        DELETE FROM clarification_submit_replay_hints
        WHERE NOT EXISTS (
          SELECT 1
          FROM clarification_rounds
          WHERE clarification_rounds.id = clarification_submit_replay_hints.clarification_round_id
            AND clarification_rounds.status = 'sealed'
            AND clarification_rounds.successor_status = 'not_materialized'
        )
      `,
    )
    .run();

  return result.changes;
}

export function readClarificationRoundProjection(
  db: SqliteDatabase,
  roundId: ClarificationRoundRef,
): ClarificationRoundProjection | null {
  const row = readClarificationRoundRow(db, roundId);

  return row === null ? null : mapClarificationRoundRow(row, db);
}

export function readClarificationRoundsForThread(
  db: SqliteDatabase,
  threadId: ClarificationThreadRef,
  options: { throughRoundIndex?: number } = {},
): ClarificationRoundProjection[] {
  const rows =
    options.throughRoundIndex === undefined
      ? db
          .prepare<[ClarificationThreadRef], ClarificationRoundRow>(
            `
              SELECT *
              FROM clarification_rounds
              WHERE clarification_thread_id = ?
              ORDER BY round_index ASC
            `,
          )
          .all(threadId)
      : db
          .prepare<[ClarificationThreadRef, number], ClarificationRoundRow>(
            `
              SELECT *
              FROM clarification_rounds
              WHERE clarification_thread_id = ?
                AND round_index <= ?
              ORDER BY round_index ASC
            `,
          )
          .all(threadId, options.throughRoundIndex);

  return rows.map((row) => mapClarificationRoundRow(row, db));
}

export function readTaskCompileClarificationRoundsByWorkflowRef(
  db: SqliteDatabase,
  workflowRef: WorkflowInvocationRef,
): ClarificationRoundProjection[] {
  const threads = db
    .prepare<[WorkflowInvocationRef], { id: ClarificationThreadRef }>(
      `
        SELECT id
        FROM clarification_threads
        WHERE owner_kind = 'task_compile'
          AND owner_workflow_ref = ?
        ORDER BY created_at ASC, id ASC
      `,
    )
    .all(workflowRef);

  if (threads.length === 0) {
    return [];
  }
  if (threads.length !== 1 || threads[0] === undefined) {
    throw new Error("Task Compile workflow has multiple clarification threads");
  }

  return readClarificationRoundsForThread(db, threads[0].id);
}

export function readClarificationThreadResponse(
  db: SqliteDatabase,
  threadId: ClarificationThreadRef,
): GetClarificationThreadResponse | null {
  const threadRow = readClarificationThreadRow(db, threadId);
  if (threadRow === null) {
    return null;
  }

  const roundRows = db
    .prepare<[ClarificationThreadRef], ClarificationRoundRow>(
      `
        SELECT *
        FROM clarification_rounds
        WHERE clarification_thread_id = ?
        ORDER BY round_index ASC
      `,
    )
    .all(threadId);

  const rounds: ClarificationRoundSummaryProjection[] = roundRows.map((row) => {
    const requestPayload = parseJson<ClarificationRequestPayload>(row.request_payload_json, {
      summary: "",
      request: "",
    });
    const summary: ClarificationRoundSummaryProjection = {
      id: row.id,
      thread_id: row.clarification_thread_id,
      round_index: row.round_index,
      status: row.status,
      summary: requestPayload.summary,
      successor_status: row.successor_status,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
    if (requestPayload.title !== undefined) {
      summary.title = requestPayload.title;
    }
    if (row.submitted_at !== null) {
      summary.submitted_at = row.submitted_at;
    }

    return summary;
  });

  return {
    thread: mapClarificationThreadRow(threadRow),
    rounds,
  };
}
