import { createHash } from "node:crypto";

import type {
  IntegrationManagedReferenceDisposition,
  TrustedManagedReferenceIngestionCommand,
} from "@tutti/shared/schemas/internal";
import { isTrustedManagedReferenceIngestionCommand } from "@tutti/shared/schemas/internal";

import type { HostProjectStore, SqliteDatabase } from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import {
  readManagedReferenceSnapshotState,
  WorkspaceOpsError,
  writeManagedReferenceSnapshot,
} from "../workspace-ops/index.js";

import { publishManagedReferenceSnapshotChanged } from "./managed-reference-snapshots.js";
import type { ReferenceSummaryStarter } from "./types.js";

type ManagedReferenceSourceRow = {
  source_ref: string;
  adapter_key: string;
  reference_path: string;
  accepted_revision_ref: string | null;
  accepted_blob_oid: string | null;
  accepted_content_sha256: string | null;
  last_operation_ref: string | null;
  last_expected_blob_oid: string | null;
  last_outcome: "created" | "updated" | "unchanged" | null;
  pending_operation_ref: string | null;
  pending_revision_ref: string | null;
  pending_content_sha256: string | null;
  pending_expected_blob_oid: string | null;
  side_effects_pending: 0 | 1;
  last_checked_at: string | null;
  last_accepted_at: string | null;
  created_at: string;
  updated_at: string;
};

/** Dedicated source records identify snapshots; filenames and text are not provenance. */
export function readManagedReferenceSourcePaths(db: SqliteDatabase): ReadonlySet<string> {
  return new Set(
    db
      .prepare<[], { reference_path: string }>(
        "SELECT reference_path FROM managed_reference_sources WHERE accepted_revision_ref IS NOT NULL",
      )
      .all()
      .map((row) => row.reference_path),
  );
}

export type ResolvedManagedReferenceContent = {
  content: Buffer;
  complete: () => Promise<void>;
  abort: () => Promise<void>;
};

export type IngestTrustedManagedReferenceOptions = {
  store: HostProjectStore;
  workspaceRoot: string;
  events: WorkspaceEventBus;
  command: TrustedManagedReferenceIngestionCommand;
  resolveContent: () => Promise<ResolvedManagedReferenceContent>;
  referenceSummaries?: ReferenceSummaryStarter;
  now?: () => Date;
};

function readSource(db: SqliteDatabase, sourceRef: string): ManagedReferenceSourceRow | null {
  return (
    db
      .prepare<
        [string],
        ManagedReferenceSourceRow
      >("SELECT * FROM managed_reference_sources WHERE source_ref = ?")
      .get(sourceRef) ?? null
  );
}

function sourceIdentityMatches(
  row: ManagedReferenceSourceRow,
  command: TrustedManagedReferenceIngestionCommand,
): boolean {
  return (
    row.adapter_key === command.source.adapter_key &&
    row.reference_path === command.source.reference_path
  );
}

function duplicateDisposition(
  row: ManagedReferenceSourceRow,
): IntegrationManagedReferenceDisposition | null {
  if (
    row.last_outcome === null ||
    row.accepted_blob_oid === null ||
    row.accepted_revision_ref === null
  ) {
    return null;
  }
  return {
    kind: "duplicate",
    outcome: row.last_outcome,
    current_blob_oid: row.accepted_blob_oid,
  };
}

function completedOperationMatches(
  row: ManagedReferenceSourceRow,
  command: TrustedManagedReferenceIngestionCommand,
): boolean {
  return (
    sourceIdentityMatches(row, command) &&
    row.accepted_revision_ref === command.remote_revision_ref &&
    row.accepted_content_sha256 === command.content.sha256 &&
    row.last_expected_blob_oid === (command.expected_host_blob_oid ?? null)
  );
}

function prepareSource(
  db: SqliteDatabase,
  command: TrustedManagedReferenceIngestionCommand,
  nowIso: string,
): { row: ManagedReferenceSourceRow } | IntegrationManagedReferenceDisposition {
  const existing = readSource(db, command.source.source_ref);
  if (existing !== null) {
    if (!sourceIdentityMatches(existing, command)) {
      return { kind: "conflict", reason_code: "managed_reference_source_conflict" };
    }
    if (existing.last_operation_ref === command.operation_ref) {
      if (!completedOperationMatches(existing, command)) {
        return { kind: "conflict", reason_code: "managed_reference_operation_conflict" };
      }
      return (
        duplicateDisposition(existing) ?? {
          kind: "host_unavailable",
          retryable: true,
          reason_code: "managed_reference_recovery_pending",
        }
      );
    }
    if (existing.pending_operation_ref === command.operation_ref) {
      if (
        existing.pending_revision_ref !== command.remote_revision_ref ||
        existing.pending_content_sha256 !== command.content.sha256 ||
        existing.pending_expected_blob_oid !== (command.expected_host_blob_oid ?? null)
      ) {
        return { kind: "conflict", reason_code: "managed_reference_operation_conflict" };
      }
      return { row: existing };
    }
    if (existing.accepted_blob_oid !== (command.expected_host_blob_oid ?? null)) {
      return { kind: "conflict", reason_code: "managed_reference_checkpoint_stale" };
    }
  } else if (command.expected_host_blob_oid !== undefined) {
    return { kind: "conflict", reason_code: "managed_reference_source_missing" };
  }

  db.prepare<[string, string, string, string, string, string, string | null, string, string]>(
    `
      INSERT INTO managed_reference_sources (
        source_ref, adapter_key, reference_path, pending_operation_ref,
        pending_revision_ref, pending_content_sha256, pending_expected_blob_oid,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_ref) DO UPDATE SET
        pending_operation_ref = excluded.pending_operation_ref,
        pending_revision_ref = excluded.pending_revision_ref,
        pending_content_sha256 = excluded.pending_content_sha256,
        pending_expected_blob_oid = excluded.pending_expected_blob_oid,
        updated_at = excluded.updated_at
    `,
  ).run(
    command.source.source_ref,
    command.source.adapter_key,
    command.source.reference_path,
    command.operation_ref,
    command.remote_revision_ref,
    command.content.sha256,
    command.expected_host_blob_oid ?? null,
    nowIso,
    nowIso,
  );
  return {
    row: readSource(db, command.source.source_ref) as ManagedReferenceSourceRow,
  };
}

function finalizeAccepted(options: {
  db: SqliteDatabase;
  command: TrustedManagedReferenceIngestionCommand;
  blobOid: string;
  outcome: "created" | "updated" | "unchanged";
  sideEffectsPending: boolean;
  nowIso: string;
}): ManagedReferenceSourceRow {
  options.db
    .prepare<
      [
        string,
        string,
        string,
        string,
        string | null,
        string,
        number,
        string,
        string,
        string,
        string,
      ]
    >(
      `
        UPDATE managed_reference_sources
        SET accepted_revision_ref = ?, accepted_blob_oid = ?, accepted_content_sha256 = ?,
            last_operation_ref = ?, last_expected_blob_oid = ?, last_outcome = ?,
            pending_operation_ref = NULL, pending_revision_ref = NULL,
            pending_content_sha256 = NULL, pending_expected_blob_oid = NULL,
            side_effects_pending = ?, last_checked_at = ?, last_accepted_at = ?, updated_at = ?
        WHERE source_ref = ?
      `,
    )
    .run(
      options.command.remote_revision_ref,
      options.blobOid,
      options.command.content.sha256,
      options.command.operation_ref,
      options.command.expected_host_blob_oid ?? null,
      options.outcome,
      options.sideEffectsPending ? 1 : 0,
      options.nowIso,
      options.nowIso,
      options.nowIso,
      options.command.source.source_ref,
    );
  return readSource(options.db, options.command.source.source_ref) as ManagedReferenceSourceRow;
}

function clearSideEffectsPending(db: SqliteDatabase, sourceRef: string, nowIso: string): void {
  db.prepare<[string, string]>(
    `
      UPDATE managed_reference_sources
      SET side_effects_pending = 0, updated_at = ?
      WHERE source_ref = ?
    `,
  ).run(nowIso, sourceRef);
}

function sha256(content: Buffer): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function accepted(
  outcome: "created" | "updated" | "unchanged",
  blobOid: string,
): IntegrationManagedReferenceDisposition {
  return { kind: outcome, current_blob_oid: blobOid };
}

export async function ingestTrustedManagedReference(
  options: IngestTrustedManagedReferenceOptions,
): Promise<IntegrationManagedReferenceDisposition> {
  const command = options.command;
  if (!isTrustedManagedReferenceIngestionCommand(command)) {
    return { kind: "invalid", reason_code: "trusted_managed_reference_command_invalid" };
  }
  const now = options.now ?? (() => new Date());
  const nowIso = now().toISOString();
  const existing = readSource(options.store.db, command.source.source_ref);
  if (
    existing?.last_operation_ref === command.operation_ref &&
    !completedOperationMatches(existing, command)
  ) {
    return { kind: "conflict", reason_code: "managed_reference_operation_conflict" };
  }
  if (
    existing?.last_operation_ref === command.operation_ref &&
    existing.side_effects_pending === 1 &&
    existing.accepted_blob_oid !== null
  ) {
    publishManagedReferenceSnapshotChanged({
      events: options.events,
      path: existing.reference_path,
      ...(options.referenceSummaries === undefined
        ? {}
        : { referenceSummaries: options.referenceSummaries }),
    });
    clearSideEffectsPending(options.store.db, existing.source_ref, now().toISOString());
    return duplicateDisposition(existing) as IntegrationManagedReferenceDisposition;
  }
  let current: ReturnType<typeof readManagedReferenceSnapshotState>;
  try {
    current = readManagedReferenceSnapshotState({
      workspaceRoot: options.workspaceRoot,
      path: command.source.reference_path,
      now,
    });
  } catch (error) {
    return error instanceof WorkspaceOpsError && error.code === "conflict"
      ? { kind: "conflict", reason_code: "managed_reference_workspace_changed" }
      : { kind: "invalid", reason_code: "managed_reference_snapshot_rejected" };
  }
  if (existing === null && current.exists) {
    return { kind: "conflict", reason_code: "managed_reference_path_conflict" };
  }
  const prepared = prepareSource(options.store.db, command, nowIso);
  if (!("row" in prepared)) {
    return prepared;
  }
  if (
    prepared.row.accepted_blob_oid !== null &&
    (!current.exists ||
      (current.blob_oid !== prepared.row.accepted_blob_oid &&
        current.content_sha256 !== command.content.sha256))
  ) {
    return { kind: "conflict", reason_code: "managed_reference_workspace_changed" };
  }

  if (current.exists && current.content_sha256 === command.content.sha256) {
    const outcome =
      prepared.row.accepted_blob_oid === null
        ? "created"
        : prepared.row.accepted_content_sha256 === command.content.sha256
          ? "unchanged"
          : "updated";
    finalizeAccepted({
      db: options.store.db,
      command,
      blobOid: current.blob_oid,
      outcome,
      sideEffectsPending: outcome !== "unchanged",
      nowIso,
    });
    if (outcome !== "unchanged") {
      publishManagedReferenceSnapshotChanged({
        events: options.events,
        path: command.source.reference_path,
        ...(options.referenceSummaries === undefined
          ? {}
          : { referenceSummaries: options.referenceSummaries }),
      });
      clearSideEffectsPending(options.store.db, command.source.source_ref, now().toISOString());
    }
    return accepted(outcome, current.blob_oid);
  }

  let staged: ResolvedManagedReferenceContent;
  try {
    staged = await options.resolveContent();
  } catch {
    return {
      kind: "host_unavailable",
      retryable: true,
      reason_code: "managed_reference_stage_unavailable",
    };
  }
  try {
    if (
      staged.content.byteLength !== command.content.size_bytes ||
      sha256(staged.content) !== command.content.sha256
    ) {
      await staged.abort();
      return { kind: "invalid", reason_code: "managed_reference_content_mismatch" };
    }
    const result = writeManagedReferenceSnapshot({
      workspaceRoot: options.workspaceRoot,
      path: command.source.reference_path,
      content: staged.content,
      ...(prepared.row.accepted_blob_oid === null
        ? {}
        : { expectedBlobOid: prepared.row.accepted_blob_oid }),
      note: "Managed Feishu Docx snapshot.",
      now,
    });
    finalizeAccepted({
      db: options.store.db,
      command,
      blobOid: result.file.blob_oid,
      outcome: result.disposition,
      sideEffectsPending: result.disposition !== "unchanged",
      nowIso: now().toISOString(),
    });
    try {
      await staged.complete();
    } catch {
      // The accepted Host snapshot is authoritative; staging cleanup is best effort.
    }
    if (result.disposition !== "unchanged") {
      publishManagedReferenceSnapshotChanged({
        events: options.events,
        path: result.file.path,
        ...(options.referenceSummaries === undefined
          ? {}
          : { referenceSummaries: options.referenceSummaries }),
      });
      clearSideEffectsPending(options.store.db, command.source.source_ref, now().toISOString());
    }
    return accepted(result.disposition, result.file.blob_oid);
  } catch (error) {
    try {
      await staged.abort();
    } catch {
      // Preserve the original stable disposition.
    }
    if (error instanceof WorkspaceOpsError && error.code === "conflict") {
      return { kind: "conflict", reason_code: "managed_reference_workspace_changed" };
    }
    return { kind: "invalid", reason_code: "managed_reference_snapshot_rejected" };
  }
}
