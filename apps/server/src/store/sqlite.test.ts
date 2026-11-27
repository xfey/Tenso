import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createIdempotencyKey,
  createProjectId,
  createWorkflowInvocationRef,
  createActivityRef,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  createMainChatAgentMessage,
  createMainChatMessage,
  readMainChatMessageWindow,
} from "../collaboration-state/index.js";
import {
  finalizeCommandIdempotencyRecordAsInterrupted,
  initializeHostStoreMetadata,
  loadStoreMigrations,
  openHostProjectDatabase,
  openHostProjectStore,
  recoverInProgressCommandIdempotencyRecords,
  readInProgressCommandIdempotencyRecords,
  withHostStoreTransaction,
} from "./index.js";
import { applyStoreMigrations } from "./migrations.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

function withTempDatabase<T>(fn: (dbPath: string) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-host-store-"));
  try {
    return fn(join(tempDir, "tutti.sqlite"));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("host SQLite store infrastructure", () => {
  it("preserves terminal submissions and command links across provider-failure migration", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        const migrations = loadStoreMigrations(migrationsDirectory);
        applyStoreMigrations(db, migrations.slice(0, 26));
        const workflow = createWorkflowInvocationRef(),
          activity = createActivityRef(),
          command = createIdempotencyKey(),
          now = "2026-10-10T00:00:00.000Z";
        db.prepare("INSERT INTO task_compile_requests VALUES (?,?,?,?,?,?)").run(
          workflow,
          activity,
          activity,
          now,
          "task_compile_failed",
          now,
        );
        db.prepare(
          "INSERT INTO command_idempotency_records (command_id,command_name,request_hash,status,created_at,updated_at) VALUES (?,?,?,'in_progress',?,?)",
        ).run(command, "scratchpad.submit", "fixture", now, now);
        db.prepare("INSERT INTO task_compile_request_commands VALUES (?,?)").run(command, workflow);
        const before = db.prepare("SELECT * FROM task_compile_requests").all(),
          links = db.prepare("SELECT * FROM task_compile_request_commands").all();
        applyStoreMigrations(db, migrations);
        expect(db.prepare("SELECT * FROM task_compile_requests").all()).toEqual(before);
        expect(db.prepare("SELECT * FROM task_compile_request_commands").all()).toEqual(links);
        expect(() =>
          db
            .prepare("UPDATE task_compile_requests SET failure_code = 'arbitrary_provider_text'")
            .run(),
        ).toThrow();
        db.prepare(
          "UPDATE task_compile_requests SET failure_code = 'provider_quota_or_billing_required'",
        ).run();
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(() => db.prepare("DELETE FROM task_compile_requests").run()).toThrow();
      } finally {
        db.close();
      }
    });
  });
  it("upgrades queued Chat notices without rewriting old requests or inventing sync attempts", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        const migrations = loadStoreMigrations(migrationsDirectory);
        applyStoreMigrations(db, migrations.slice(0, 25));
        const message = createMainChatMessage(db, {
          body: "@tenso explain",
          author: { kind: "human" },
        });
        db.prepare(
          "INSERT INTO chat_requests (trigger_message_id, status, phase, created_at, updated_at) VALUES (?, 'queued', 'queue', ?, ?)",
        ).run(message.id, message.created_at, message.created_at);
        const before = db.prepare("SELECT * FROM chat_requests").get();
        expect(applyStoreMigrations(db, migrations).map((item) => item.version)).toEqual([
          "0026_context_sync_and_chat_locale",
          "0027_task_compile_provider_failure",
          "0028_collaboration_lifecycle",
          "0029_platform_answer_segments",
          "0030_procedure_failure_diagnostics",
          "0031_project_notifications",
        ]);
        expect(db.prepare("SELECT * FROM chat_requests").get()).toEqual({
          ...(before as object),
          notice_locale: "en",
        });
        expect(db.prepare("SELECT * FROM context_sync_completion_attempts").all()).toEqual([]);
        expect(() =>
          db.prepare("UPDATE chat_requests SET notice_locale = 'unsupported'").run(),
        ).toThrow();
        expect(applyStoreMigrations(db, migrations)).toEqual([]);
      } finally {
        db.close();
      }
    });
  });

  it.each(["pending", "captured"] as const)(
    "backfills only live %s submission identity without changing its inputs",
    (kind) => {
      withTempDatabase((dbPath) => {
        const db = openHostProjectDatabase({ databasePath: dbPath });
        try {
          const migrations = loadStoreMigrations(migrationsDirectory);
          applyStoreMigrations(db, migrations.slice(0, 24));
          const workflow = createWorkflowInvocationRef();
          const activity = createActivityRef();
          const timestamp = "2026-09-17T00:00:00.000Z";
          const table =
            kind === "pending" ? "pending_task_compile_submissions" : "active_task_compile_context";
          if (kind === "pending")
            db.prepare(
              "INSERT INTO pending_task_compile_submissions (id, workflow_ref, accepted_activity_ref, requested_at) VALUES ('current', ?, ?, ?)",
            ).run(workflow, activity, timestamp);
          else
            db.prepare(
              "INSERT INTO active_task_compile_context (id, workflow_ref, captured_by_activity_ref, submitted_at, topic, background_summary, current_consensus_json, open_questions_json, task_changes_json, scratchpad_updated_at) VALUES ('current', ?, ?, ?, 'Topic', 'Context', '[]', '[]', '[]', ?)",
            ).run(workflow, activity, timestamp, timestamp);
          const before = db.prepare(`SELECT * FROM ${table}`).all();
          expect(applyStoreMigrations(db, migrations).map((item) => item.version)).toEqual([
            "0025_task_compile_requests",
            "0026_context_sync_and_chat_locale",
            "0027_task_compile_provider_failure",
            "0028_collaboration_lifecycle",
            "0029_platform_answer_segments",
            "0030_procedure_failure_diagnostics",
            "0031_project_notifications",
          ]);
          expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual(before);
          expect(db.prepare("SELECT * FROM task_compile_requests").all()).toEqual([
            {
              workflow_ref: workflow,
              accepted_activity_ref: activity,
              current_activity_ref: activity,
              created_at: timestamp,
              failure_code: null,
              closed_at: null,
            },
          ]);
          expect(db.prepare("SELECT * FROM task_compile_request_commands").all()).toEqual([]);
          expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
          expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
        } finally {
          db.close();
        }
      });
    },
  );
  it("adds Chat requests without backfilling or changing historical messages", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        const migrations = loadStoreMigrations(migrationsDirectory);
        applyStoreMigrations(db, migrations.slice(0, 23));
        createMainChatMessage(db, {
          body: "@tenso historical question",
          author: { kind: "human" },
        });
        const before = readMainChatMessageWindow(db);
        expect(applyStoreMigrations(db, migrations).map((migration) => migration.version)).toEqual([
          "0024_chat_requests",
          "0025_task_compile_requests",
          "0026_context_sync_and_chat_locale",
          "0027_task_compile_provider_failure",
          "0028_collaboration_lifecycle",
          "0029_platform_answer_segments",
          "0030_procedure_failure_diagnostics",
          "0031_project_notifications",
        ]);
        expect(readMainChatMessageWindow(db)).toEqual(before);
        expect(db.prepare("SELECT * FROM chat_requests").all()).toEqual([]);
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      } finally {
        db.close();
      }
    });
  });

  it("initializes PRAGMA, applies real migrations, and records checksums", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        const migrations = loadStoreMigrations(migrationsDirectory);
        const applied = applyStoreMigrations(
          db,
          migrations,
          () => new Date("2026-04-30T00:00:00.000Z"),
        );

        expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
        expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
        expect(applied.map((migration) => migration.version)).toEqual([
          "0001_init",
          "0002_allow_sealed_round_successor_note",
          "0003_drop_scratchpad_source_message_refs",
          "0004_read_state",
          "0005_provider_usage",
          "0006_scratchpad_source_state",
          "0007_workspace_signal_read_state_scopes",
          "0008_provider_usage_anchors",
          "0009_project_timeline_events",
          "0010_project_brief",
          "0011_message_author_avatar",
          "0012_scratchpad_receipts",
          "0013_scratchpad_receipt_sources",
          "0014_scratchpad_task_compile_context",
          "0015_control_plane_intents",
          "0016_external_source_mappings",
          "0017_platform_outbound_intents",
          "0018_platform_outbound_events",
          "0019_platform_outbound_card_content",
          "0020_managed_reference_sources",
          "0021_external_reference_reads",
          "0022_clarification_projection_cursors",
          "0023_communication_language",
          "0024_chat_requests",
          "0025_task_compile_requests",
          "0026_context_sync_and_chat_locale",
          "0027_task_compile_provider_failure",
          "0028_collaboration_lifecycle",
          "0029_platform_answer_segments",
          "0030_procedure_failure_diagnostics",
          "0031_project_notifications",
        ]);
        expect(
          db
            .prepare<
              [],
              { version: string; checksum: string; applied_at: string }
            >("SELECT version, checksum, applied_at FROM schema_migrations")
            .all(),
        ).toEqual([
          {
            version: "0001_init",
            checksum: migrations[0]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0002_allow_sealed_round_successor_note",
            checksum: migrations[1]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0003_drop_scratchpad_source_message_refs",
            checksum: migrations[2]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0004_read_state",
            checksum: migrations[3]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0005_provider_usage",
            checksum: migrations[4]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0006_scratchpad_source_state",
            checksum: migrations[5]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0007_workspace_signal_read_state_scopes",
            checksum: migrations[6]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0008_provider_usage_anchors",
            checksum: migrations[7]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0009_project_timeline_events",
            checksum: migrations[8]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0010_project_brief",
            checksum: migrations[9]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0011_message_author_avatar",
            checksum: migrations[10]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0012_scratchpad_receipts",
            checksum: migrations[11]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0013_scratchpad_receipt_sources",
            checksum: migrations[12]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0014_scratchpad_task_compile_context",
            checksum: migrations[13]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0015_control_plane_intents",
            checksum: migrations[14]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0016_external_source_mappings",
            checksum: migrations[15]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0017_platform_outbound_intents",
            checksum: migrations[16]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0018_platform_outbound_events",
            checksum: migrations[17]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0019_platform_outbound_card_content",
            checksum: migrations[18]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0020_managed_reference_sources",
            checksum: migrations[19]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0021_external_reference_reads",
            checksum: migrations[20]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0022_clarification_projection_cursors",
            checksum: migrations[21]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0023_communication_language",
            checksum: migrations[22]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0024_chat_requests",
            checksum: migrations[23]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0025_task_compile_requests",
            checksum: migrations[24]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0026_context_sync_and_chat_locale",
            checksum: migrations[25]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0027_task_compile_provider_failure",
            checksum: migrations[26]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0028_collaboration_lifecycle",
            checksum: migrations[27]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0029_platform_answer_segments",
            checksum: migrations[28]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0030_procedure_failure_diagnostics",
            checksum: migrations[29]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
          {
            version: "0031_project_notifications",
            checksum: migrations[30]?.checksum,
            applied_at: "2026-04-30T00:00:00.000Z",
          },
        ]);
        expect(
          db
            .prepare<[], { name: string }>("PRAGMA table_info(scratchpad)")
            .all()
            .map((column) => column.name),
        ).not.toContain("source_message_refs_json");
        expect(
          db
            .prepare<[], { name: string }>("PRAGMA table_info(project_brief)")
            .all()
            .map((column) => column.name),
        ).toEqual([
          "id",
          "product_summary",
          "tech_summary",
          "structure_summary",
          "principles_summary",
          "source_docs_json",
          "updated_by_activity_ref",
          "updated_by_workflow_ref",
          "updated_at",
        ]);
        expect(
          db
            .prepare<[], { name: string }>("PRAGMA table_info(scratchpad_source_state)")
            .all()
            .map((column) => column.name),
        ).toEqual([
          "id",
          "cycle_start_cursor_created_at",
          "cycle_start_cursor_message_id",
          "refreshed_through_cursor_created_at",
          "refreshed_through_cursor_message_id",
          "dirty_since",
          "in_flight_activity_ref",
          "in_flight_started_at",
          "last_completed_at",
          "last_failed_at",
          "backoff_until",
          "updated_at",
          "in_flight_intent_id",
        ]);
        expect(
          db
            .prepare<[], { name: string }>("PRAGMA table_info(active_task_compile_context)")
            .all()
            .map((column) => column.name),
        ).toContain("source_window_through_message_id");
        expect(
          db
            .prepare<[], { name: string }>("PRAGMA table_info(control_plane_intents)")
            .all()
            .map((column) => column.name),
        ).toEqual([
          "intent_id",
          "kind",
          "owner_kind",
          "owner_ref",
          "dedupe_key",
          "lane",
          "priority",
          "state",
          "available_at",
          "claim_token",
          "lease_expires_at",
          "attempt_count",
          "last_error_code",
          "created_at",
          "updated_at",
          "completed_at",
        ]);
        expect(
          db
            .prepare<[], { name: string }>("PRAGMA table_info(pending_task_compile_submissions)")
            .all()
            .map((column) => column.name),
        ).toEqual([
          "id",
          "workflow_ref",
          "accepted_activity_ref",
          "requested_at",
          "source_window_after_created_at",
          "source_window_after_message_id",
          "source_window_through_created_at",
          "source_window_through_message_id",
        ]);
      } finally {
        db.close();
      }
    });
  });

  it("initializes store metadata and protects project binding", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        applyStoreMigrations(db, loadStoreMigrations(migrationsDirectory));
        const projectId = createProjectId();

        expect(
          initializeHostStoreMetadata(db, {
            projectId,
            now: () => new Date("2026-04-30T00:00:00.000Z"),
          }),
        ).toMatchObject({
          project_id: projectId,
          schema_version: 1,
        });
        expect(() =>
          initializeHostStoreMetadata(db, {
            projectId: createProjectId(),
          }),
        ).toThrow("Host store metadata project_id mismatch");
      } finally {
        db.close();
      }
    });
  });

  it("upgrades existing platform outbound intents without losing handoff state", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        const migrations = loadStoreMigrations(migrationsDirectory);
        const timestamp = "2026-08-31T00:00:00.000Z";
        applyStoreMigrations(db, migrations.slice(0, 17), () => new Date(timestamp));
        const trigger = createMainChatAgentMessage(db, {
          body: "Trigger",
          now: () => new Date(timestamp),
        });
        const canonical = createMainChatAgentMessage(db, {
          body: "Response",
          now: () => new Date(timestamp),
        });
        const intentRef = createIdempotencyKey();
        db.prepare<[string, string, string, string, string, string]>(
          `
            INSERT INTO platform_outbound_intents (
              intent_ref, platform, installation_ref, binding_ref,
              trigger_message_id, canonical_message_id, disposition,
              next_attempt_at, created_at, updated_at
            ) VALUES (?, 'feishu', 'installation_fixture', 'binding_fixture', ?, ?,
                      'pending', ?, ?, ?)
          `,
        ).run(intentRef, trigger.id, canonical.id, timestamp, timestamp, timestamp);

        expect(
          applyStoreMigrations(db, migrations, () => new Date("2026-08-31T00:01:00.000Z")).map(
            (migration) => migration.version,
          ),
        ).toEqual([
          "0018_platform_outbound_events",
          "0019_platform_outbound_card_content",
          "0020_managed_reference_sources",
          "0021_external_reference_reads",
          "0022_clarification_projection_cursors",
          "0023_communication_language",
          "0024_chat_requests",
          "0025_task_compile_requests",
          "0026_context_sync_and_chat_locale",
          "0027_task_compile_provider_failure",
          "0028_collaboration_lifecycle",
          "0029_platform_answer_segments",
          "0030_procedure_failure_diagnostics",
          "0031_project_notifications",
        ]);
        expect(
          db
            .prepare<
              [string],
              {
                event_kind: string;
                event_key: string;
                subject_kind: string;
                subject_ref: string;
                target_kind: string;
                trigger_message_id: string | null;
                canonical_message_id: string | null;
                content_text: string | null;
                content_json: string | null;
                disposition: string;
              }
            >(
              `
                SELECT event_kind, event_key, subject_kind, subject_ref, target_kind,
                       trigger_message_id, canonical_message_id, content_text, content_json,
                       disposition
                FROM platform_outbound_intents
                WHERE intent_ref = ?
              `,
            )
            .get(intentRef),
        ).toEqual({
          event_kind: "chat_response",
          event_key: `chat_response:${canonical.id}`,
          subject_kind: "message",
          subject_ref: canonical.id,
          target_kind: "project",
          trigger_message_id: trigger.id,
          canonical_message_id: canonical.id,
          content_text: null,
          content_json: null,
          disposition: "pending",
        });
      } finally {
        db.close();
      }
    });
  });

  it("provides transaction helper and command recovery skeleton", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        applyStoreMigrations(db, loadStoreMigrations(migrationsDirectory));

        withHostStoreTransaction(db, (tx) => {
          tx.prepare<[string, string, string, string, string, string]>(
            `
              INSERT INTO command_idempotency_records (
                command_id, command_name, target_ref, request_hash, status, created_at, updated_at
              )
              VALUES (?, ?, ?, ?, 'in_progress', ?, ?)
            `,
          ).run(
            "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "messages.create",
            "main_chat",
            "sha256:example",
            "2026-04-30T00:00:00.000Z",
            "2026-04-30T00:00:00.000Z",
          );
        });

        expect(readInProgressCommandIdempotencyRecords(db)).toEqual([
          {
            command_id: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            command_name: "messages.create",
            target_ref: "main_chat",
            request_hash: "sha256:example",
            updated_at: "2026-04-30T00:00:00.000Z",
          },
        ]);
        expect(
          finalizeCommandIdempotencyRecordAsInterrupted(
            db,
            "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            () => new Date("2026-04-30T00:01:00.000Z"),
          ),
        ).toBe(true);
        expect(readInProgressCommandIdempotencyRecords(db)).toEqual([]);
      } finally {
        db.close();
      }
    });
  });

  it("lets command recovery resolvers complete provable in-progress records", () => {
    withTempDatabase((dbPath) => {
      const db = openHostProjectDatabase({ databasePath: dbPath });
      try {
        applyStoreMigrations(db, loadStoreMigrations(migrationsDirectory));

        withHostStoreTransaction(db, (tx) => {
          tx.prepare<[string, string, string, string, string, string]>(
            `
              INSERT INTO command_idempotency_records (
                command_id, command_name, target_ref, request_hash, status, created_at, updated_at
              )
              VALUES (?, ?, ?, ?, 'in_progress', ?, ?)
            `,
          ).run(
            "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "test.provable",
            "target",
            "sha256:example",
            "2026-04-30T00:00:00.000Z",
            "2026-04-30T00:00:00.000Z",
          );
        });

        expect(
          recoverInProgressCommandIdempotencyRecords(db, {
            resolve: () => ({
              status: "completed",
              disposition: { kind: "already_done" },
            }),
            now: () => new Date("2026-04-30T00:01:00.000Z"),
          }),
        ).toEqual({
          total_count: 1,
          completed_count: 1,
          failed_count: 0,
          interrupted_count: 0,
        });
        expect(
          db
            .prepare<[], { status: string; disposition_json: string }>(
              `
                SELECT status, disposition_json
                FROM command_idempotency_records
                WHERE command_id = 'idem_01ARZ3NDEKTSV4RRFFQ69G5FAV'
              `,
            )
            .get(),
        ).toMatchObject({
          status: "completed",
          disposition_json: JSON.stringify({ kind: "already_done" }),
        });
      } finally {
        db.close();
      }
    });
  });

  it("opens the project store lifecycle and finalizes stale in-progress commands", () => {
    withTempDatabase((dbPath) => {
      const localStoreRoot = join(dbPath, "..", "project-store");
      const projectId = createProjectId();
      const first = openHostProjectStore({
        localStoreRoot,
        projectId,
        migrationsDirectory,
        now: () => new Date("2026-04-30T00:00:00.000Z"),
      });
      try {
        expect(first.database_path).toBe(join(localStoreRoot, "tutti.sqlite"));
        expect(existsSync(first.database_path)).toBe(true);
        expect(first.metadata.project_id).toBe(projectId);
        expect(first.applied_migrations.map((migration) => migration.version)).toEqual([
          "0001_init",
          "0002_allow_sealed_round_successor_note",
          "0003_drop_scratchpad_source_message_refs",
          "0004_read_state",
          "0005_provider_usage",
          "0006_scratchpad_source_state",
          "0007_workspace_signal_read_state_scopes",
          "0008_provider_usage_anchors",
          "0009_project_timeline_events",
          "0010_project_brief",
          "0011_message_author_avatar",
          "0012_scratchpad_receipts",
          "0013_scratchpad_receipt_sources",
          "0014_scratchpad_task_compile_context",
          "0015_control_plane_intents",
          "0016_external_source_mappings",
          "0017_platform_outbound_intents",
          "0018_platform_outbound_events",
          "0019_platform_outbound_card_content",
          "0020_managed_reference_sources",
          "0021_external_reference_reads",
          "0022_clarification_projection_cursors",
          "0023_communication_language",
          "0024_chat_requests",
          "0025_task_compile_requests",
          "0026_context_sync_and_chat_locale",
          "0027_task_compile_provider_failure",
          "0028_collaboration_lifecycle",
          "0029_platform_answer_segments",
          "0030_procedure_failure_diagnostics",
          "0031_project_notifications",
        ]);
        expect(first.command_recovery).toEqual({
          total_count: 0,
          completed_count: 0,
          failed_count: 0,
          interrupted_count: 0,
        });

        first.db
          .prepare<[string, string, string, string, string, string]>(
            `
              INSERT INTO command_idempotency_records (
                command_id, command_name, target_ref, request_hash, status, created_at, updated_at
              )
              VALUES (?, ?, ?, ?, 'in_progress', ?, ?)
            `,
          )
          .run(
            "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "messages.create",
            "main_chat",
            "sha256:example",
            "2026-04-30T00:00:00.000Z",
            "2026-04-30T00:00:00.000Z",
          );
      } finally {
        first.close();
      }

      const second = openHostProjectStore({
        localStoreRoot,
        projectId,
        migrationsDirectory,
        now: () => new Date("2026-04-30T00:01:00.000Z"),
      });
      try {
        expect(second.applied_migrations).toEqual([]);
        expect(second.command_recovery).toMatchObject({
          total_count: 1,
          interrupted_count: 1,
        });
        expect(second.interrupted_command_count).toBe(1);
        expect(readInProgressCommandIdempotencyRecords(second.db)).toEqual([]);
        expect(
          second.db
            .prepare<[], { status: string; disposition_json: string }>(
              `
                SELECT status, disposition_json
                FROM command_idempotency_records
                WHERE command_id = 'idem_01ARZ3NDEKTSV4RRFFQ69G5FAV'
              `,
            )
            .get(),
        ).toMatchObject({
          status: "failed",
          disposition_json: JSON.stringify({
            kind: "interrupted",
            retry_with_new_command_id: true,
          }),
        });
      } finally {
        second.close();
      }
    });
  });
});
