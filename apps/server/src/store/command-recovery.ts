import {
  createInterruptedCommandDisposition,
  redactCommandDisposition,
} from "@tutti/shared/utils/command-idempotency";

import type { SqliteDatabase } from "./sqlite.js";

export type InProgressCommandIdempotencyRecord = {
  command_id: string;
  command_name: string;
  target_ref: string | null;
  request_hash: string;
  updated_at: string;
};

export type CommandRecoveryResolution = {
  status: "completed" | "failed";
  disposition: unknown;
};

export type CommandRecoveryResolver = (
  db: SqliteDatabase,
  record: InProgressCommandIdempotencyRecord,
) => CommandRecoveryResolution | null;

export type CommandRecoveryScanResult = {
  total_count: number;
  completed_count: number;
  failed_count: number;
  interrupted_count: number;
};

export function readInProgressCommandIdempotencyRecords(
  db: SqliteDatabase,
): InProgressCommandIdempotencyRecord[] {
  return db
    .prepare<[], InProgressCommandIdempotencyRecord>(
      `
        SELECT command_id, command_name, target_ref, request_hash, updated_at
        FROM command_idempotency_records
        WHERE status = 'in_progress'
        ORDER BY updated_at ASC, command_name ASC, command_id ASC
      `,
    )
    .all();
}

function finalizeCommandIdempotencyRecord(options: {
  db: SqliteDatabase;
  commandId: string;
  status: "completed" | "failed";
  disposition: unknown;
  now: () => Date;
}): boolean {
  const completedAt = options.now().toISOString();
  const dispositionJson = JSON.stringify(redactCommandDisposition(options.disposition));
  const result = options.db
    .prepare<[string, string, string, string, string]>(
      `
        UPDATE command_idempotency_records
        SET status = ?,
            disposition_json = ?,
            updated_at = ?,
            completed_at = ?
        WHERE command_id = ?
          AND status = 'in_progress'
      `,
    )
    .run(options.status, dispositionJson, completedAt, completedAt, options.commandId);

  return result.changes > 0;
}

export function finalizeCommandIdempotencyRecordAsInterrupted(
  db: SqliteDatabase,
  commandId: string,
  now: () => Date = () => new Date(),
): boolean {
  return finalizeCommandIdempotencyRecord({
    db,
    commandId,
    status: "failed",
    disposition: createInterruptedCommandDisposition(),
    now,
  });
}

export function recoverInProgressCommandIdempotencyRecords(
  db: SqliteDatabase,
  input: {
    resolve?: CommandRecoveryResolver;
    now?: () => Date;
  } = {},
): CommandRecoveryScanResult {
  const records = readInProgressCommandIdempotencyRecords(db);
  const now = input.now ?? (() => new Date());
  const result: CommandRecoveryScanResult = {
    total_count: records.length,
    completed_count: 0,
    failed_count: 0,
    interrupted_count: 0,
  };

  for (const record of records) {
    const resolution = input.resolve?.(db, record) ?? null;
    if (resolution !== null) {
      if (
        finalizeCommandIdempotencyRecord({
          db,
          commandId: record.command_id,
          status: resolution.status,
          disposition: resolution.disposition,
          now,
        })
      ) {
        if (resolution.status === "completed") {
          result.completed_count += 1;
        } else {
          result.failed_count += 1;
        }
      }
      continue;
    }

    if (finalizeCommandIdempotencyRecordAsInterrupted(db, record.command_id, now)) {
      result.interrupted_count += 1;
    }
  }

  return result;
}
