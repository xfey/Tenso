import type { ActivityRef, ControlPlaneIntentId, MessageId } from "@tutti/shared/ids";

import type { SqliteDatabase } from "../store/index.js";

import type { ScratchpadSourceStateRow } from "./storage-types.js";
import { nowIso } from "./serialization.js";

export type ScratchpadMainChatCursor = {
  created_at: string;
  message_id: MessageId;
};

export type ScratchpadSourceState = {
  cycle_start_cursor?: ScratchpadMainChatCursor;
  refreshed_through_cursor?: ScratchpadMainChatCursor;
  dirty_since?: string;
  in_flight?: {
    activity_ref: ActivityRef;
    started_at: string;
    intent_id?: ControlPlaneIntentId;
  };
  backoff_until?: string;
  last_completed_at?: string;
  last_failed_at?: string;
  updated_at?: string;
};

export type ScratchpadSourceCursorUpdate = {
  refreshed_through_cursor?: ScratchpadMainChatCursor;
};

function mapScratchpadSourceStateRow(row: ScratchpadSourceStateRow | undefined) {
  const state: ScratchpadSourceState = {};
  if (row === undefined) {
    return state;
  }

  if (row.cycle_start_cursor_created_at !== null && row.cycle_start_cursor_message_id !== null) {
    state.cycle_start_cursor = {
      created_at: row.cycle_start_cursor_created_at,
      message_id: row.cycle_start_cursor_message_id as MessageId,
    };
  }
  if (
    row.refreshed_through_cursor_created_at !== null &&
    row.refreshed_through_cursor_message_id !== null
  ) {
    state.refreshed_through_cursor = {
      created_at: row.refreshed_through_cursor_created_at,
      message_id: row.refreshed_through_cursor_message_id as MessageId,
    };
  }
  if (row.dirty_since !== null) {
    state.dirty_since = row.dirty_since;
  }
  if (row.in_flight_activity_ref !== null && row.in_flight_started_at !== null) {
    state.in_flight = {
      activity_ref: row.in_flight_activity_ref as ActivityRef,
      started_at: row.in_flight_started_at,
      ...(row.in_flight_intent_id === null
        ? {}
        : { intent_id: row.in_flight_intent_id as ControlPlaneIntentId }),
    };
  }
  if (row.backoff_until !== null) {
    state.backoff_until = row.backoff_until;
  }
  if (row.last_completed_at !== null) {
    state.last_completed_at = row.last_completed_at;
  }
  if (row.last_failed_at !== null) {
    state.last_failed_at = row.last_failed_at;
  }
  state.updated_at = row.updated_at;

  return state;
}

function isIsoAfter(left: string, right: string): boolean {
  return new Date(left).getTime() > new Date(right).getTime();
}

function nextDirtySinceForSourceChange(current: ScratchpadSourceState, changedAt: string): string {
  if (current.in_flight === undefined) {
    return current.dirty_since ?? changedAt;
  }

  if (
    current.dirty_since !== undefined &&
    isIsoAfter(current.dirty_since, current.in_flight.started_at)
  ) {
    return current.dirty_since;
  }

  if (!isIsoAfter(changedAt, current.in_flight.started_at)) {
    return new Date(new Date(current.in_flight.started_at).getTime() + 1).toISOString();
  }

  return changedAt;
}

function dirtySinceAfterRefreshSuccess(current: ScratchpadSourceState): string | null {
  if (
    current.dirty_since !== undefined &&
    current.in_flight !== undefined &&
    isIsoAfter(current.dirty_since, current.in_flight.started_at)
  ) {
    return current.dirty_since;
  }

  return null;
}

export function readScratchpadSourceState(db: SqliteDatabase): ScratchpadSourceState {
  const row = db
    .prepare<[], ScratchpadSourceStateRow>(
      `
        SELECT
          cycle_start_cursor_created_at,
          cycle_start_cursor_message_id,
          refreshed_through_cursor_created_at,
          refreshed_through_cursor_message_id,
          dirty_since,
          in_flight_activity_ref,
          in_flight_started_at,
          in_flight_intent_id,
          last_completed_at,
          last_failed_at,
          backoff_until,
          updated_at
        FROM scratchpad_source_state
        WHERE id = 'current'
      `,
    )
    .get();

  return mapScratchpadSourceStateRow(row);
}

export function markScratchpadSourceDirty(
  db: SqliteDatabase,
  input: { now?: () => Date } = {},
): ScratchpadSourceState {
  const updatedAt = nowIso(input.now);
  const dirtySince = nextDirtySinceForSourceChange(readScratchpadSourceState(db), updatedAt);
  db.prepare<[string, string], never>(
    `
      INSERT INTO scratchpad_source_state (
        id,
        dirty_since,
        updated_at
      )
      VALUES ('current', ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        dirty_since = excluded.dirty_since,
        updated_at = excluded.updated_at
    `,
  ).run(dirtySince, updatedAt);

  return readScratchpadSourceState(db);
}

export function markScratchpadRefreshStarted(
  db: SqliteDatabase,
  input: { activityRef: ActivityRef; intentId?: ControlPlaneIntentId; now?: () => Date },
): ScratchpadSourceState {
  const updatedAt = nowIso(input.now);
  db.prepare<[ActivityRef, string, ControlPlaneIntentId | null, string], never>(
    `
      INSERT INTO scratchpad_source_state (
        id,
        in_flight_activity_ref,
        in_flight_started_at,
        in_flight_intent_id,
        updated_at
      )
      VALUES ('current', ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        in_flight_activity_ref = excluded.in_flight_activity_ref,
        in_flight_started_at = excluded.in_flight_started_at,
        in_flight_intent_id = excluded.in_flight_intent_id,
        updated_at = excluded.updated_at
    `,
  ).run(input.activityRef, updatedAt, input.intentId ?? null, updatedAt);

  return readScratchpadSourceState(db);
}

export function markScratchpadRefreshSucceeded(
  db: SqliteDatabase,
  input: ScratchpadSourceCursorUpdate & { now?: () => Date },
): ScratchpadSourceState {
  const updatedAt = nowIso(input.now);
  const current = readScratchpadSourceState(db);
  const refreshedThroughCursor = input.refreshed_through_cursor ?? current.refreshed_through_cursor;
  const dirtySince = dirtySinceAfterRefreshSuccess(current);

  db.prepare<[string | null, string | null, string | null, string, string], never>(
    `
      INSERT INTO scratchpad_source_state (
        id,
        refreshed_through_cursor_created_at,
        refreshed_through_cursor_message_id,
        dirty_since,
        in_flight_activity_ref,
        in_flight_started_at,
        in_flight_intent_id,
        last_completed_at,
        backoff_until,
        updated_at
      )
      VALUES ('current', ?, ?, ?, NULL, NULL, NULL, ?, NULL, ?)
      ON CONFLICT(id) DO UPDATE SET
        refreshed_through_cursor_created_at = excluded.refreshed_through_cursor_created_at,
        refreshed_through_cursor_message_id = excluded.refreshed_through_cursor_message_id,
        dirty_since = excluded.dirty_since,
        in_flight_activity_ref = NULL,
        in_flight_started_at = NULL,
        in_flight_intent_id = NULL,
        last_completed_at = excluded.last_completed_at,
        backoff_until = NULL,
        updated_at = excluded.updated_at
    `,
  ).run(
    refreshedThroughCursor?.created_at ?? null,
    refreshedThroughCursor?.message_id ?? null,
    dirtySince,
    updatedAt,
    updatedAt,
  );

  return readScratchpadSourceState(db);
}

export function markScratchpadRefreshFailed(
  db: SqliteDatabase,
  input: { backoffUntil?: string; now?: () => Date } = {},
): ScratchpadSourceState {
  const updatedAt = nowIso(input.now);
  db.prepare<[string, string, string | null, string], never>(
    `
      INSERT INTO scratchpad_source_state (
        id,
        dirty_since,
        in_flight_activity_ref,
        in_flight_started_at,
        in_flight_intent_id,
        last_failed_at,
        backoff_until,
        updated_at
      )
      VALUES ('current', ?, NULL, NULL, NULL, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        dirty_since = COALESCE(scratchpad_source_state.dirty_since, excluded.dirty_since),
        in_flight_activity_ref = NULL,
        in_flight_started_at = NULL,
        in_flight_intent_id = NULL,
        last_failed_at = excluded.last_failed_at,
        backoff_until = excluded.backoff_until,
        updated_at = excluded.updated_at
    `,
  ).run(updatedAt, updatedAt, input.backoffUntil ?? null, updatedAt);

  return readScratchpadSourceState(db);
}

export function recoverStaleScratchpadRefresh(
  db: SqliteDatabase,
  input: { now?: () => Date } = {},
): boolean {
  const current = readScratchpadSourceState(db);
  if (current.in_flight === undefined) {
    return false;
  }

  const updatedAt = nowIso(input.now);
  const result = db
    .prepare<[string, string, string, ActivityRef], never>(
      `
        UPDATE scratchpad_source_state
        SET
          dirty_since = COALESCE(dirty_since, in_flight_started_at, ?),
          in_flight_activity_ref = NULL,
          in_flight_started_at = NULL,
          in_flight_intent_id = NULL,
          last_failed_at = ?,
          backoff_until = NULL,
          updated_at = ?
        WHERE id = 'current' AND in_flight_activity_ref = ?
      `,
    )
    .run(updatedAt, updatedAt, updatedAt, current.in_flight.activity_ref);

  return result.changes === 1;
}
