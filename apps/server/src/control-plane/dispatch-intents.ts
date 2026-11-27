import { createControlPlaneIntentId, type ControlPlaneIntentId } from "@tutti/shared/ids";

import type { SqliteDatabase } from "../store/index.js";

export const CONTROL_PLANE_INTENT_KINDS = [
  "task_compile_start",
  "task_compile_continuation",
  "task_bound_follow_up",
  "scratchpad_refresh",
  "reference_summary_refresh",
  "run_dispatch",
] as const;

export type ControlPlaneIntentKind = (typeof CONTROL_PLANE_INTENT_KINDS)[number];

export const CONTROL_PLANE_INTENT_OWNER_KINDS = [
  "task_compile",
  "clarification_round",
  "scratchpad",
  "reference_summary",
  "task_run",
] as const;

export type ControlPlaneIntentOwnerKind = (typeof CONTROL_PLANE_INTENT_OWNER_KINDS)[number];

export type ControlPlaneIntentLane = "foreground" | "scratchpad_background" | "run";
export type ControlPlaneIntentState =
  | "pending"
  | "claimed"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";
export type ControlPlaneIntentTerminalState = Extract<
  ControlPlaneIntentState,
  "completed" | "failed" | "cancelled"
>;

export type ControlPlaneIntent = {
  intent_id: ControlPlaneIntentId;
  kind: ControlPlaneIntentKind;
  owner_kind: ControlPlaneIntentOwnerKind;
  owner_ref: string;
  dedupe_key: string;
  lane: ControlPlaneIntentLane;
  priority: number;
  state: ControlPlaneIntentState;
  available_at: string;
  claim_token?: string;
  lease_expires_at?: string;
  attempt_count: number;
  last_error_code?: string;
  created_at: string;
  updated_at: string;
  completed_at?: string;
};

type ControlPlaneIntentRow = {
  intent_id: string;
  kind: ControlPlaneIntentKind;
  owner_kind: ControlPlaneIntentOwnerKind;
  owner_ref: string;
  dedupe_key: string;
  lane: ControlPlaneIntentLane;
  priority: number;
  state: ControlPlaneIntentState;
  available_at: string;
  claim_token: string | null;
  lease_expires_at: string | null;
  attempt_count: number;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

const CONTROL_PLANE_INTENT_COLUMNS = `
  intent_id,
  kind,
  owner_kind,
  owner_ref,
  dedupe_key,
  lane,
  priority,
  state,
  available_at,
  claim_token,
  lease_expires_at,
  attempt_count,
  last_error_code,
  created_at,
  updated_at,
  completed_at
`;

function nowIso(now: (() => Date) | undefined): string {
  return (now?.() ?? new Date()).toISOString();
}

function mapIntentRow(row: ControlPlaneIntentRow): ControlPlaneIntent {
  return {
    intent_id: row.intent_id as ControlPlaneIntentId,
    kind: row.kind,
    owner_kind: row.owner_kind,
    owner_ref: row.owner_ref,
    dedupe_key: row.dedupe_key,
    lane: row.lane,
    priority: row.priority,
    state: row.state,
    available_at: row.available_at,
    attempt_count: row.attempt_count,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(row.claim_token === null ? {} : { claim_token: row.claim_token }),
    ...(row.lease_expires_at === null ? {} : { lease_expires_at: row.lease_expires_at }),
    ...(row.last_error_code === null ? {} : { last_error_code: row.last_error_code }),
    ...(row.completed_at === null ? {} : { completed_at: row.completed_at }),
  };
}

export function readControlPlaneIntent(
  db: SqliteDatabase,
  intentId: ControlPlaneIntentId,
): ControlPlaneIntent | null {
  const row = db
    .prepare<
      [ControlPlaneIntentId],
      ControlPlaneIntentRow
    >(`SELECT ${CONTROL_PLANE_INTENT_COLUMNS} FROM control_plane_intents WHERE intent_id = ?`)
    .get(intentId);

  return row === undefined ? null : mapIntentRow(row);
}

export function readControlPlaneIntentByDedupeKey(
  db: SqliteDatabase,
  dedupeKey: string,
): ControlPlaneIntent | null {
  const row = db
    .prepare<
      [string],
      ControlPlaneIntentRow
    >(`SELECT ${CONTROL_PLANE_INTENT_COLUMNS} FROM control_plane_intents WHERE dedupe_key = ?`)
    .get(dedupeKey);

  return row === undefined ? null : mapIntentRow(row);
}

export function enqueueControlPlaneIntent(
  db: SqliteDatabase,
  input: {
    kind: ControlPlaneIntentKind;
    ownerKind: ControlPlaneIntentOwnerKind;
    ownerRef: string;
    dedupeKey: string;
    lane: ControlPlaneIntentLane;
    priority?: number;
    availableAt?: string;
    now?: () => Date;
  },
): { intent: ControlPlaneIntent; created: boolean } {
  const createdAt = nowIso(input.now);
  const intentId = createControlPlaneIntentId();
  const result = db
    .prepare<
      [
        ControlPlaneIntentId,
        string,
        string,
        string,
        string,
        string,
        number,
        string,
        string,
        string,
      ],
      never
    >(
      `
        INSERT INTO control_plane_intents (
          intent_id,
          kind,
          owner_kind,
          owner_ref,
          dedupe_key,
          lane,
          priority,
          state,
          available_at,
          attempt_count,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?, ?)
        ON CONFLICT(dedupe_key) DO NOTHING
      `,
    )
    .run(
      intentId,
      input.kind,
      input.ownerKind,
      input.ownerRef,
      input.dedupeKey,
      input.lane,
      input.priority ?? 100,
      input.availableAt ?? createdAt,
      createdAt,
      createdAt,
    );
  const intent = readControlPlaneIntentByDedupeKey(db, input.dedupeKey);
  if (intent === null) {
    throw new Error("Control Plane intent enqueue did not materialize a durable row");
  }

  return { intent, created: result.changes === 1 };
}

export function listPendingControlPlaneIntents(
  db: SqliteDatabase,
  input: { now?: () => Date; limit?: number } = {},
): ControlPlaneIntent[] {
  const rows = db
    .prepare<[string, number], ControlPlaneIntentRow>(
      `
        SELECT ${CONTROL_PLANE_INTENT_COLUMNS}
        FROM control_plane_intents
        WHERE state = 'pending' AND available_at <= ?
        ORDER BY priority ASC, available_at ASC, created_at ASC, intent_id ASC
        LIMIT ?
      `,
    )
    .all(nowIso(input.now), input.limit ?? 100);

  return rows.map(mapIntentRow);
}

export function listNonTerminalControlPlaneIntentsByKind(
  db: SqliteDatabase,
  kind: ControlPlaneIntentKind,
): ControlPlaneIntent[] {
  const rows = db
    .prepare<[ControlPlaneIntentKind], ControlPlaneIntentRow>(
      `
        SELECT ${CONTROL_PLANE_INTENT_COLUMNS}
        FROM control_plane_intents
        WHERE kind = ? AND state IN ('pending', 'claimed', 'running')
        ORDER BY created_at ASC, intent_id ASC
      `,
    )
    .all(kind);

  return rows.map(mapIntentRow);
}

export function listExpiredControlPlaneIntentClaims(
  db: SqliteDatabase,
  input: { now?: () => Date; limit?: number } = {},
): ControlPlaneIntent[] {
  const rows = db
    .prepare<[string, number], ControlPlaneIntentRow>(
      `
        SELECT ${CONTROL_PLANE_INTENT_COLUMNS}
        FROM control_plane_intents
        WHERE state IN ('claimed', 'running') AND lease_expires_at <= ?
        ORDER BY lease_expires_at ASC, intent_id ASC
        LIMIT ?
      `,
    )
    .all(nowIso(input.now), input.limit ?? 100);

  return rows.map(mapIntentRow);
}

export function listActiveControlPlaneIntentClaims(db: SqliteDatabase): ControlPlaneIntent[] {
  const rows = db
    .prepare<[], ControlPlaneIntentRow>(
      `
        SELECT ${CONTROL_PLANE_INTENT_COLUMNS}
        FROM control_plane_intents
        WHERE state IN ('claimed', 'running')
        ORDER BY updated_at ASC, intent_id ASC
      `,
    )
    .all();

  return rows.map(mapIntentRow);
}

export function claimControlPlaneIntent(
  db: SqliteDatabase,
  input: {
    intentId: ControlPlaneIntentId;
    claimToken: string;
    leaseExpiresAt: string;
    now?: () => Date;
  },
): ControlPlaneIntent | null {
  const updatedAt = nowIso(input.now);
  const row = db
    .prepare<[string, string, string, ControlPlaneIntentId, string], ControlPlaneIntentRow>(
      `
        UPDATE control_plane_intents
        SET
          state = 'claimed',
          claim_token = ?,
          lease_expires_at = ?,
          attempt_count = attempt_count + 1,
          last_error_code = NULL,
          updated_at = ?
        WHERE intent_id = ? AND state = 'pending' AND available_at <= ?
        RETURNING ${CONTROL_PLANE_INTENT_COLUMNS}
      `,
    )
    .get(input.claimToken, input.leaseExpiresAt, updatedAt, input.intentId, updatedAt);

  return row === undefined ? null : mapIntentRow(row);
}

export function markControlPlaneIntentRunning(
  db: SqliteDatabase,
  input: {
    intentId: ControlPlaneIntentId;
    claimToken: string;
    leaseExpiresAt: string;
    now?: () => Date;
  },
): ControlPlaneIntent | null {
  const updatedAt = nowIso(input.now);
  const row = db
    .prepare<[string, string, ControlPlaneIntentId, string], ControlPlaneIntentRow>(
      `
        UPDATE control_plane_intents
        SET state = 'running', lease_expires_at = ?, updated_at = ?
        WHERE intent_id = ? AND state = 'claimed' AND claim_token = ?
        RETURNING ${CONTROL_PLANE_INTENT_COLUMNS}
      `,
    )
    .get(input.leaseExpiresAt, updatedAt, input.intentId, input.claimToken);

  return row === undefined ? null : mapIntentRow(row);
}

export function renewControlPlaneIntentLease(
  db: SqliteDatabase,
  input: {
    intentId: ControlPlaneIntentId;
    claimToken: string;
    leaseExpiresAt: string;
    now?: () => Date;
  },
): boolean {
  const result = db
    .prepare<[string, string, ControlPlaneIntentId, string], never>(
      `
        UPDATE control_plane_intents
        SET lease_expires_at = ?, updated_at = ?
        WHERE intent_id = ? AND state IN ('claimed', 'running') AND claim_token = ?
      `,
    )
    .run(input.leaseExpiresAt, nowIso(input.now), input.intentId, input.claimToken);

  return result.changes === 1;
}

export function releaseControlPlaneIntentClaim(
  db: SqliteDatabase,
  input: {
    intentId: ControlPlaneIntentId;
    claimToken: string;
    availableAt?: string;
    errorCode?: string;
    now?: () => Date;
  },
): ControlPlaneIntent | null {
  const updatedAt = nowIso(input.now);
  const row = db
    .prepare<[string, string | null, string, ControlPlaneIntentId, string], ControlPlaneIntentRow>(
      `
        UPDATE control_plane_intents
        SET
          state = 'pending',
          available_at = ?,
          claim_token = NULL,
          lease_expires_at = NULL,
          last_error_code = ?,
          updated_at = ?
        WHERE intent_id = ? AND state = 'claimed' AND claim_token = ?
        RETURNING ${CONTROL_PLANE_INTENT_COLUMNS}
      `,
    )
    .get(
      input.availableAt ?? updatedAt,
      input.errorCode ?? null,
      updatedAt,
      input.intentId,
      input.claimToken,
    );

  return row === undefined ? null : mapIntentRow(row);
}

export function requeueExpiredControlPlaneIntentClaim(
  db: SqliteDatabase,
  input: {
    intentId: ControlPlaneIntentId;
    expectedClaimToken: string;
    availableAt?: string;
    errorCode: string;
    now?: () => Date;
  },
): ControlPlaneIntent | null {
  const updatedAt = nowIso(input.now);
  const row = db
    .prepare<[string, string, string, ControlPlaneIntentId, string, string], ControlPlaneIntentRow>(
      `
        UPDATE control_plane_intents
        SET
          state = 'pending',
          available_at = ?,
          claim_token = NULL,
          lease_expires_at = NULL,
          last_error_code = ?,
          updated_at = ?
        WHERE
          intent_id = ?
          AND state IN ('claimed', 'running')
          AND claim_token = ?
          AND lease_expires_at <= ?
        RETURNING ${CONTROL_PLANE_INTENT_COLUMNS}
      `,
    )
    .get(
      input.availableAt ?? updatedAt,
      input.errorCode,
      updatedAt,
      input.intentId,
      input.expectedClaimToken,
      updatedAt,
    );

  return row === undefined ? null : mapIntentRow(row);
}

export function requeueOrphanedControlPlaneIntentClaim(
  db: SqliteDatabase,
  input: {
    intentId: ControlPlaneIntentId;
    expectedClaimToken: string;
    errorCode: string;
    now?: () => Date;
  },
): ControlPlaneIntent | null {
  const updatedAt = nowIso(input.now);
  const row = db
    .prepare<[string, string, string, ControlPlaneIntentId, string], ControlPlaneIntentRow>(
      `
        UPDATE control_plane_intents
        SET
          state = 'pending',
          available_at = ?,
          claim_token = NULL,
          lease_expires_at = NULL,
          last_error_code = ?,
          updated_at = ?
        WHERE
          intent_id = ?
          AND state IN ('claimed', 'running')
          AND claim_token = ?
        RETURNING ${CONTROL_PLANE_INTENT_COLUMNS}
      `,
    )
    .get(updatedAt, input.errorCode, updatedAt, input.intentId, input.expectedClaimToken);

  return row === undefined ? null : mapIntentRow(row);
}

export function settleClaimedControlPlaneIntent(
  db: SqliteDatabase,
  input: {
    intentId: ControlPlaneIntentId;
    claimToken: string;
    state: ControlPlaneIntentTerminalState;
    errorCode?: string;
    now?: () => Date;
  },
): ControlPlaneIntent | null {
  const completedAt = nowIso(input.now);
  const row = db
    .prepare<
      [string, string | null, string, string, ControlPlaneIntentId, string],
      ControlPlaneIntentRow
    >(
      `
        UPDATE control_plane_intents
        SET
          state = ?,
          claim_token = NULL,
          lease_expires_at = NULL,
          last_error_code = ?,
          updated_at = ?,
          completed_at = ?
        WHERE intent_id = ? AND state IN ('claimed', 'running') AND claim_token = ?
        RETURNING ${CONTROL_PLANE_INTENT_COLUMNS}
      `,
    )
    .get(
      input.state,
      input.errorCode ?? null,
      completedAt,
      completedAt,
      input.intentId,
      input.claimToken,
    );

  return row === undefined ? null : mapIntentRow(row);
}

export function settlePendingControlPlaneIntent(
  db: SqliteDatabase,
  input: {
    intentId: ControlPlaneIntentId;
    state: ControlPlaneIntentTerminalState;
    errorCode?: string;
    now?: () => Date;
  },
): ControlPlaneIntent | null {
  const completedAt = nowIso(input.now);
  const row = db
    .prepare<[string, string | null, string, string, ControlPlaneIntentId], ControlPlaneIntentRow>(
      `
        UPDATE control_plane_intents
        SET state = ?, last_error_code = ?, updated_at = ?, completed_at = ?
        WHERE intent_id = ? AND state = 'pending'
        RETURNING ${CONTROL_PLANE_INTENT_COLUMNS}
      `,
    )
    .get(input.state, input.errorCode ?? null, completedAt, completedAt, input.intentId);

  return row === undefined ? null : mapIntentRow(row);
}
