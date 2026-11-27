import { createHash } from "node:crypto";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  createCommandRequestCanonicalInput,
  createInterruptedCommandDisposition,
  decideCommandReplay,
  redactCommandDisposition,
  type CommandIdempotencyRecordLike,
  type CommandReplayDecision,
} from "@tutti/shared/utils/command-idempotency";

import { withHostStoreTransaction, type SqliteDatabase } from "../../store/index.js";

export type CommandRequestHashInput = {
  command_name: string;
  target_ref?: string | null;
  payload: unknown;
};

export type CommandIdempotencyRecordRow = {
  command_id: IdempotencyKey;
  command_name: string;
  target_ref: string | null;
  request_hash: string;
  status: "in_progress" | "completed" | "failed";
  disposition_json: string | null;
};

export type ExecuteIdempotentCommandOptions<TDisposition, TResult> = {
  db: SqliteDatabase;
  command_id: IdempotencyKey;
  command_name: string;
  target_ref?: string | null;
  payload: unknown;
  now?: () => Date;
  execute: (tx: SqliteDatabase) => {
    disposition: TDisposition;
    result?: TResult;
  };
};

export type ExecuteIdempotentCommandResult<TDisposition, TResult> = {
  command_id: IdempotencyKey;
  disposition: TDisposition;
  result?: TResult;
  replayed: boolean;
};

export class CommandReplayMismatchError extends Error {
  readonly statusCode = 409;
  readonly code = "command_replay_mismatch";

  constructor() {
    super("Command idempotency replay payload does not match the original request");
    this.name = "CommandReplayMismatchError";
  }
}

export function createCommandRequestHash(input: CommandRequestHashInput): string {
  const canonicalInput = createCommandRequestCanonicalInput(input);
  const digest = createHash("sha256").update(canonicalInput, "utf8").digest("hex");

  return `sha256:${digest}`;
}

export function decideCommandIdempotencyReplay(
  record: CommandIdempotencyRecordLike | null | undefined,
  input: CommandRequestHashInput,
): CommandReplayDecision {
  return decideCommandReplay(record, createCommandRequestHash(input));
}

function parseDisposition(json: string | null): unknown {
  if (json === null) {
    return undefined;
  }

  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

export function readCommandIdempotencyRecord(
  db: SqliteDatabase,
  commandId: IdempotencyKey,
): CommandIdempotencyRecordLike | null {
  const row = db
    .prepare<[IdempotencyKey], CommandIdempotencyRecordRow>(
      `
        SELECT
          command_id,
          command_name,
          target_ref,
          request_hash,
          status,
          disposition_json
        FROM command_idempotency_records
        WHERE command_id = ?
      `,
    )
    .get(commandId);
  if (row === undefined) {
    return null;
  }

  return {
    command_id: row.command_id,
    command_name: row.command_name,
    target_ref: row.target_ref,
    request_hash: row.request_hash,
    status: row.status,
    disposition: parseDisposition(row.disposition_json),
  };
}

function startCommandIdempotencyRecord(options: {
  db: SqliteDatabase;
  command_id: IdempotencyKey;
  command_name: string;
  target_ref: string | null | undefined;
  request_hash: string;
  now: string;
}): void {
  options.db
    .prepare<[IdempotencyKey, string, string | null, string, string, string]>(
      `
        INSERT INTO command_idempotency_records (
          command_id,
          command_name,
          target_ref,
          request_hash,
          status,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, 'in_progress', ?, ?)
      `,
    )
    .run(
      options.command_id,
      options.command_name,
      options.target_ref ?? null,
      options.request_hash,
      options.now,
      options.now,
    );
}

function completeCommandIdempotencyRecord(options: {
  db: SqliteDatabase;
  command_id: IdempotencyKey;
  disposition: unknown;
  now: string;
}): void {
  options.db
    .prepare<[string, string, string, IdempotencyKey]>(
      `
        UPDATE command_idempotency_records
        SET status = 'completed',
            disposition_json = ?,
            updated_at = ?,
            completed_at = ?
        WHERE command_id = ?
          AND status = 'in_progress'
      `,
    )
    .run(
      JSON.stringify(redactCommandDisposition(options.disposition)),
      options.now,
      options.now,
      options.command_id,
    );
}

function interruptCommandIdempotencyRecord(options: {
  db: SqliteDatabase;
  command_id: IdempotencyKey;
  now: string;
}): void {
  const disposition = createInterruptedCommandDisposition();
  options.db
    .prepare<[string, string, string, IdempotencyKey]>(
      `
        UPDATE command_idempotency_records
        SET status = 'failed',
            disposition_json = ?,
            updated_at = ?,
            completed_at = ?
        WHERE command_id = ?
          AND status = 'in_progress'
      `,
    )
    .run(JSON.stringify(disposition), options.now, options.now, options.command_id);
}

export function executeIdempotentCommand<TDisposition, TResult>(
  options: ExecuteIdempotentCommandOptions<TDisposition, TResult>,
): ExecuteIdempotentCommandResult<TDisposition, TResult> {
  const now = (options.now ?? (() => new Date()))().toISOString();
  const request = {
    command_name: options.command_name,
    target_ref: options.target_ref ?? null,
    payload: options.payload,
  };
  const requestHash = createCommandRequestHash(request);

  return withHostStoreTransaction(options.db, (tx) => {
    const replay = decideCommandReplay(
      readCommandIdempotencyRecord(tx, options.command_id),
      requestHash,
    );
    if (replay.kind === "mismatch") {
      throw new CommandReplayMismatchError();
    }

    if (replay.kind === "replay") {
      return {
        command_id: options.command_id,
        disposition: replay.disposition as TDisposition,
        replayed: true,
      };
    }

    if (replay.kind === "in_progress") {
      interruptCommandIdempotencyRecord({
        db: tx,
        command_id: options.command_id,
        now,
      });

      return {
        command_id: options.command_id,
        disposition: replay.disposition as TDisposition,
        replayed: true,
      };
    }

    startCommandIdempotencyRecord({
      db: tx,
      command_id: options.command_id,
      command_name: options.command_name,
      target_ref: options.target_ref,
      request_hash: requestHash,
      now,
    });
    const executed = options.execute(tx);
    completeCommandIdempotencyRecord({
      db: tx,
      command_id: options.command_id,
      disposition: executed.disposition,
      now,
    });

    return {
      command_id: options.command_id,
      disposition: executed.disposition,
      ...(executed.result === undefined ? {} : { result: executed.result }),
      replayed: false,
    };
  });
}
