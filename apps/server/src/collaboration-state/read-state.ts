import type { ReadStateScope, ReadStateSummaryProjection } from "@tutti/shared/schemas/api";

import type { SqliteDatabase } from "../store/index.js";

import type {
  MarkReadStateScopeInput,
  MarkReadStateScopeResult,
  ReadReadStateSummaryInput,
  RecordReadNotificationEventInput,
} from "./types.js";
import type { ReadNotificationEventRow, ReadStateCursorRow } from "./storage-types.js";
import { nowIso } from "./serialization.js";

const READ_STATE_SCOPES = [
  "chat",
  "worklist",
  "references",
  "skills",
] as const satisfies readonly ReadStateScope[];

type LatestEventRow = Pick<ReadNotificationEventRow, "event_cursor" | "occurred_at">;

function latestEventForScope(db: SqliteDatabase, scope: ReadStateScope): LatestEventRow | null {
  return (
    db
      .prepare<[ReadStateScope], LatestEventRow>(
        `
          SELECT event_cursor, occurred_at
          FROM read_notification_events
          WHERE scope = ?
          ORDER BY event_cursor DESC
          LIMIT 1
        `,
      )
      .get(scope) ?? null
  );
}

function readCursorRow(
  db: SqliteDatabase,
  accountRef: string,
  scope: ReadStateScope,
): ReadStateCursorRow | null {
  return (
    db
      .prepare<[string, ReadStateScope], ReadStateCursorRow>(
        `
          SELECT *
          FROM read_state_cursors
          WHERE account_ref = ?
            AND scope = ?
        `,
      )
      .get(accountRef, scope) ?? null
  );
}

function fallbackReadCursorForSession(
  db: SqliteDatabase,
  scope: ReadStateScope,
  sessionCreatedAt: string,
): number {
  return (
    db
      .prepare<[ReadStateScope, string], { read_event_cursor: number | null }>(
        `
          SELECT MAX(event_cursor) AS read_event_cursor
          FROM read_notification_events
          WHERE scope = ?
            AND occurred_at <= ?
        `,
      )
      .get(scope, sessionCreatedAt)?.read_event_cursor ?? 0
  );
}

function hasUnreadEvents(input: {
  db: SqliteDatabase;
  scope: ReadStateScope;
  account_ref: string;
  read_event_cursor: number;
}): boolean {
  const row = input.db
    .prepare<[ReadStateScope, number, string], { found: 1 }>(
      `
        SELECT 1 AS found
        FROM read_notification_events
        WHERE scope = ?
          AND event_cursor > ?
          AND NOT (
            scope = 'chat'
            AND actor_kind = 'human'
            AND actor_ref = ?
          )
        LIMIT 1
      `,
    )
    .get(input.scope, input.read_event_cursor, input.account_ref);

  return row !== undefined;
}

function readEffectiveCursor(input: {
  db: SqliteDatabase;
  account_ref: string;
  scope: ReadStateScope;
  session_created_at: string;
}): number {
  const row = readCursorRow(input.db, input.account_ref, input.scope);
  if (row !== null) {
    return row.read_event_cursor;
  }

  return fallbackReadCursorForSession(input.db, input.scope, input.session_created_at);
}

export function recordReadNotificationEvent(
  db: SqliteDatabase,
  input: RecordReadNotificationEventInput,
): number {
  const createdAt = input.created_at ?? input.occurred_at;
  const result = db
    .prepare<
      [ReadStateScope, string, string, string | null, string | null, string, string],
      never
    >(
      `
        INSERT INTO read_notification_events (
          scope,
          source_kind,
          source_ref,
          actor_kind,
          actor_ref,
          occurred_at,
          created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
    )
    .run(
      input.scope,
      input.source_kind,
      input.source_ref,
      input.actor?.kind ?? null,
      input.actor?.ref ?? null,
      input.occurred_at,
      createdAt,
    );

  return Number(result.lastInsertRowid);
}

export function readReadStateSummary(
  db: SqliteDatabase,
  input: ReadReadStateSummaryInput,
): ReadStateSummaryProjection {
  const generatedAt = nowIso(input.now);
  const scopes = Object.fromEntries(
    READ_STATE_SCOPES.map((scope) => {
      const latest = latestEventForScope(db, scope);
      const latestCursor = latest?.event_cursor ?? 0;
      const readCursor = Math.min(
        readEffectiveCursor({
          db,
          account_ref: input.account_ref,
          scope,
          session_created_at: input.session_created_at,
        }),
        latestCursor,
      );
      const projection: ReadStateSummaryProjection["scopes"][ReadStateScope] = {
        scope,
        latest_event_cursor: latestCursor,
        read_event_cursor: readCursor,
        has_unread: hasUnreadEvents({
          db,
          scope,
          account_ref: input.account_ref,
          read_event_cursor: readCursor,
        }),
      };
      if (latest !== null) {
        projection.updated_at = latest.occurred_at;
      }

      return [scope, projection];
    }),
  ) as ReadStateSummaryProjection["scopes"];

  return {
    generated_at: generatedAt,
    scopes,
  };
}

export function markReadStateScope(
  db: SqliteDatabase,
  input: MarkReadStateScopeInput,
): MarkReadStateScopeResult {
  const updatedAt = nowIso(input.now);
  const latestCursor = latestEventForScope(db, input.scope)?.event_cursor ?? 0;
  const requestedCursor = input.up_to_event_cursor ?? latestCursor;
  const readCursor = Math.min(Math.max(Math.trunc(requestedCursor), 0), latestCursor);

  db.prepare<[string, ReadStateScope, number, string, string], never>(
    `
      INSERT INTO read_state_cursors (
        account_ref,
        scope,
        read_event_cursor,
        read_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(account_ref, scope) DO UPDATE SET
        read_event_cursor = max(read_state_cursors.read_event_cursor, excluded.read_event_cursor),
        read_at = excluded.read_at,
        updated_at = excluded.updated_at
    `,
  ).run(input.account_ref, input.scope, readCursor, updatedAt, updatedAt);

  return {
    read_state: readReadStateSummary(db, input),
  };
}
