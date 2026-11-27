import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  createIdempotencyKey,
  createProjectId,
  createRelayAccountRef,
  createRelayProjectRef,
  createRelayUploadRef,
} from "@tutti/shared/ids";
import type { TrustedManagedReferenceIngestionCommand } from "@tutti/shared/schemas/internal";

import { readMainChatMessageWindow } from "../collaboration-state/index.js";
import { openHostProjectStore, type HostProjectStore } from "../store/index.js";
import {
  WORKSPACE_OPS_MAINLINE_BRANCH,
  WorkspaceOpsError,
  readReferenceSummaryTargets,
  readViewerFile,
  updateReferenceSummaries,
  writeManagedReferenceSnapshot,
} from "../workspace-ops/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import {
  ingestMainChatMessage,
  ingestManagedReferenceSnapshot,
  ingestTrustedManagedReference,
  ingestReferenceFile,
} from "./index.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));
const GIT_TEST_TIMEOUT_MS = 20_000;
const now = () => new Date("2026-08-25T00:00:00.000Z");

function git(workspaceRoot: string, args: readonly string[]): string {
  const result = spawnSync("git", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr);
  }

  return result.stdout.trim();
}

async function withIngestionFixture(
  run: (fixture: {
    store: HostProjectStore;
    workspaceRoot: string;
    events: WorkspaceEventBus;
  }) => Promise<void> | void,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "tutti-collaboration-ingestion-"));
  const workspaceRoot = join(root, "workspace");
  const store = openHostProjectStore({
    localStoreRoot: join(root, "store"),
    projectId: createProjectId(),
    migrationsDirectory,
    now,
  });
  try {
    git(root, ["init", "-b", WORKSPACE_OPS_MAINLINE_BRANCH, workspaceRoot]);
    git(workspaceRoot, ["config", "user.email", "tutti@example.test"]);
    git(workspaceRoot, ["config", "user.name", "Tutti Test"]);
    writeFileSync(join(workspaceRoot, "README.md"), "# Project\n", "utf8");
    git(workspaceRoot, ["add", "README.md"]);
    git(workspaceRoot, ["commit", "-m", "Initial project"]);
    await run({
      store,
      workspaceRoot,
      events: new WorkspaceEventBus({ now }),
    });
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

describe("collaboration ingestion", () => {
  it("materializes and publishes a main-chat message only on the first command execution", async () => {
    await withIngestionFixture(({ store, events }) => {
      const commandId = createIdempotencyKey();
      const frames: string[] = [];
      const scratchpadSources: string[] = [];
      const assistantSources: string[] = [];
      let materializeCount = 0;
      events.subscribe((frame) => frames.push(frame));
      const input = {
        store,
        events,
        commandId,
        payload: { body: "@tenso Where is the project entry?" },
        author: {
          account_ref: "acct_trusted",
          display_name: "Trusted member",
        },
        materialize: () => {
          materializeCount += 1;
          return {
            kind: "message" as const,
            body: "@tenso Where is the project entry?",
          };
        },
        scratchpadSource: {
          notify(message: { body: string }) {
            scratchpadSources.push(message.body);
          },
        },
        chatAssistant: {
          register() {},
          enqueue(input: { message: { body: string } }) {
            assistantSources.push(input.message.body);
            return { triggered: true };
          },
        },
        now,
      };

      const created = ingestMainChatMessage(input);
      const replayed = ingestMainChatMessage(input);

      expect(created).toMatchObject({
        command_id: commandId,
        disposition: { kind: "created" },
        result: {
          message: {
            body: "@tenso Where is the project entry?",
            author: { kind: "human", ref: "acct_trusted" },
          },
        },
      });
      expect(replayed).toEqual(created);
      expect(materializeCount).toBe(1);
      expect(frames).toHaveLength(1);
      expect(scratchpadSources).toEqual(["@tenso Where is the project entry?"]);
      expect(assistantSources).toEqual(["@tenso Where is the project entry?"]);
      expect(readMainChatMessageWindow(store.db, { limit: 10 }).items).toHaveLength(1);
    });
  });

  it("does not materialize a rejected main-chat command again on replay", async () => {
    await withIngestionFixture(({ store, events }) => {
      const commandId = createIdempotencyKey();
      let materializeCount = 0;
      const input = {
        store,
        events,
        commandId,
        payload: { body: "Generation-bound feedback" },
        author: {
          account_ref: "acct_trusted",
          display_name: "Trusted member",
        },
        materialize: () => {
          materializeCount += 1;
          return {
            kind: "rejected" as const,
            disposition: { kind: "artifact_changed" as const },
          };
        },
        now,
      };

      const first = ingestMainChatMessage(input);
      const replay = ingestMainChatMessage(input);

      expect(first).toEqual({
        command_id: commandId,
        disposition: { kind: "artifact_changed" },
      });
      expect(replay).toEqual(first);
      expect(materializeCount).toBe(1);
      expect(readMainChatMessageWindow(store.db, { limit: 10 }).items).toEqual([]);
    });
  });

  it(
    "writes and publishes a Reference only once while keeping replay result-free",
    async () => {
      await withIngestionFixture(async ({ store, workspaceRoot, events }) => {
        const commandId = createIdempotencyKey();
        const frames: string[] = [];
        const commitCountsAtPublish: number[] = [];
        const scratchpadSources: string[] = [];
        const summaryPaths: string[][] = [];
        let committedCount = 0;
        events.subscribe((frame) => {
          frames.push(frame);
          commitCountsAtPublish.push(committedCount);
        });
        const base = {
          store,
          workspaceRoot,
          events,
          commandId,
          payload: {
            upload_id: "upload_reference_fixture",
            file_name: "Brief.md",
            size_bytes: 8,
            sha256: "sha256:1a2036951819553b36c38faad3aa3eb4aa9421072cb9ea61ea67ab7ada105f10",
            media_type: "text/markdown",
          },
          author: {
            account_ref: "acct_trusted",
            display_name: "Trusted member",
          },
          scratchpadSource: {
            notify(message: { body: string }) {
              scratchpadSources.push(message.body);
            },
          },
          referenceSummaries: {
            start(paths: string[]) {
              summaryPaths.push(paths);
            },
          },
          now,
        };

        const created = await ingestReferenceFile({
          ...base,
          content: Buffer.from("# Brief\n", "utf8"),
          afterCommit: () => {
            committedCount += 1;
            return Promise.resolve();
          },
        });
        const replayed = await ingestReferenceFile({
          ...base,
          content: undefined,
          afterCommit: () => {
            committedCount += 1;
            return Promise.resolve();
          },
        });

        expect(created).toMatchObject({
          command_id: commandId,
          disposition: { kind: "created" },
          result: {
            file: { path: "docs/reference/files/Brief.md" },
            message: {
              body: "Uploaded file: Brief.md",
              author: { kind: "human", ref: "acct_trusted" },
            },
          },
        });
        expect(replayed).toMatchObject({
          command_id: commandId,
          disposition: { kind: "created" },
        });
        expect(replayed.result).toBeUndefined();
        expect(committedCount).toBe(1);
        expect(frames).toHaveLength(2);
        expect(commitCountsAtPublish).toEqual([1, 1]);
        expect(scratchpadSources).toEqual(["Uploaded file: Brief.md"]);
        expect(summaryPaths).toEqual([["docs/reference/files/Brief.md"]]);
        expect(readMainChatMessageWindow(store.db, { limit: 10 }).items).toHaveLength(1);
        expect(
          git(workspaceRoot, ["log", "--format=%s", "--", "docs/reference"])
            .split("\n")
            .filter(Boolean),
        ).toHaveLength(1);
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "validates the managed Reference snapshot, stale summary, and refresh lifecycle",
    async () => {
      await withIngestionFixture(({ workspaceRoot, events }) => {
        const path = "docs/reference/cloud/launch-brief.md";
        const frames: string[] = [];
        const summaryPaths: string[][] = [];
        events.subscribe((frame) => frames.push(frame));
        const base = {
          workspaceRoot,
          events,
          path,
          referenceSummaries: {
            start(paths: string[]) {
              summaryPaths.push(paths);
            },
          },
          now,
        };

        const created = ingestManagedReferenceSnapshot({
          ...base,
          content: Buffer.from("# Launch brief\n\nInitial scope.\n", "utf8"),
          note: "Managed reference snapshot",
        });
        expect(created).toMatchObject({
          disposition: "created",
          file: { path },
        });
        expect(readReferenceSummaryTargets({ workspaceRoot })).toMatchObject([
          { path, summary: { status: "missing" } },
        ]);

        updateReferenceSummaries({
          workspaceRoot,
          summaries: [
            {
              path,
              status: "available",
              generated_at: "2026-08-25T00:01:00.000Z",
              source_blob_oid: created.file.blob_oid,
              summary: "The launch brief describes the initial scope.",
              read_paths: [path],
            },
          ],
          now,
        });
        expect(readReferenceSummaryTargets({ workspaceRoot })).toEqual([]);

        const updated = ingestManagedReferenceSnapshot({
          ...base,
          content: Buffer.from("# Launch brief\n\nUpdated scope and timeline.\n", "utf8"),
          expectedBlobOid: created.file.blob_oid,
        });
        expect(updated).toMatchObject({
          disposition: "updated",
          previous_blob_oid: created.file.blob_oid,
        });
        expect(updated.file.blob_oid).not.toBe(created.file.blob_oid);
        expect(readReferenceSummaryTargets({ workspaceRoot })).toMatchObject([
          {
            path,
            blob_oid: updated.file.blob_oid,
            summary: {
              status: "stale",
              text: "The launch brief describes the initial scope.",
            },
          },
        ]);

        try {
          ingestManagedReferenceSnapshot({
            ...base,
            content: Buffer.from("# Launch brief\n\nA conflicting update.\n", "utf8"),
            expectedBlobOid: created.file.blob_oid,
          });
          throw new Error("Expected stale managed Reference update to fail");
        } catch (error) {
          expect(error).toBeInstanceOf(WorkspaceOpsError);
          expect(error).toMatchObject({
            code: "conflict",
            details: { reason_code: "managed_reference_snapshot_stale" },
          });
        }

        updateReferenceSummaries({
          workspaceRoot,
          summaries: [
            {
              path,
              status: "available",
              generated_at: "2026-08-25T00:02:00.000Z",
              source_blob_oid: updated.file.blob_oid,
              summary: "The launch brief contains the updated scope and timeline.",
              read_paths: [path],
            },
          ],
          now,
        });
        expect(readReferenceSummaryTargets({ workspaceRoot })).toEqual([]);

        const unchanged = ingestManagedReferenceSnapshot({
          ...base,
          content: Buffer.from("# Launch brief\n\nUpdated scope and timeline.\n", "utf8"),
          expectedBlobOid: updated.file.blob_oid,
        });
        expect(unchanged.disposition).toBe("unchanged");
        expect(frames).toHaveLength(2);
        expect(summaryPaths).toEqual([[path], [path]]);
        const current = readViewerFile({ workspaceRoot, path });
        expect(current.content).toMatchObject({
          kind: "text",
          text: "# Launch brief\n\nUpdated scope and timeline.\n",
        });
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "accepts, checkpoints, updates, and response-loss replays a trusted managed Reference source",
    async () => {
      await withIngestionFixture(async ({ store, workspaceRoot, events }) => {
        const relayProjectRef = createRelayProjectRef();
        const installation = { platform: "feishu", installation_ref: "installation_fixture" };
        const accountRef = createRelayAccountRef();
        const path = "docs/reference/feishu-docx-fixture.txt";
        const frames: string[] = [];
        const summaries: string[][] = [];
        events.subscribe((frame) => frames.push(frame));
        const digest = (content: Buffer) =>
          `sha256:${createHash("sha256").update(content).digest("hex")}` as const;
        const command = (
          operationRef: string,
          revisionRef: string,
          content: Buffer,
          expectedBlobOid?: string,
        ): TrustedManagedReferenceIngestionCommand => ({
          protocol_version: 1,
          command_id: createIdempotencyKey(),
          operation_ref: operationRef,
          relay_project_ref: relayProjectRef,
          binding_ref: "binding_fixture",
          source: {
            source_ref: "managed_ref_fixture",
            adapter_key: "feishu_docx",
            installation,
            external_subject: {
              installation,
              subject_kind: "human",
              subject_ref: "open_id:owner_fixture",
            },
            reference_path: path,
          },
          remote_revision_ref: revisionRef,
          ...(expectedBlobOid === undefined ? {} : { expected_host_blob_oid: expectedBlobOid }),
          content: {
            size_bytes: content.byteLength,
            sha256: digest(content),
            media_type: "text/plain; charset=utf-8",
          },
          staged_upload: {
            upload_id: createRelayUploadRef(),
            file_name: "feishu-docx-fixture.txt",
            size_bytes: content.byteLength,
            sha256: digest(content),
            media_type: "text/plain; charset=utf-8",
          },
          actor: {
            kind: "human",
            account_ref: accountRef,
            display_name: "Ada",
            membership: { relay_project_ref: relayProjectRef, label: "owner" },
            channel: "platform_document_sync",
            external_subject: {
              installation,
              subject_kind: "human",
              subject_ref: "open_id:owner_fixture",
            },
            binding_ref: "binding_fixture",
            verified_at: "2026-09-07T00:00:00.000Z",
          },
        });
        const base = {
          store,
          workspaceRoot,
          events,
          referenceSummaries: { start: (paths: string[]) => summaries.push(paths) },
          now,
        };
        const firstContent = Buffer.from("Initial cloud snapshot.\n", "utf8");
        const firstCommand = command("managed_sync_1", "1", firstContent);
        let resolves = 0;
        const first = await ingestTrustedManagedReference({
          ...base,
          command: firstCommand,
          resolveContent: () => {
            resolves += 1;
            return Promise.resolve({
              content: firstContent,
              complete: () => Promise.resolve(),
              abort: () => Promise.resolve(),
            });
          },
        });
        expect(first).toMatchObject({ kind: "created" });
        const firstBlob = "current_blob_oid" in first ? first.current_blob_oid : "";
        expect(firstBlob).toHaveLength(40);
        const headAfterFirst = git(workspaceRoot, ["rev-parse", "HEAD"]);

        const replay = await ingestTrustedManagedReference({
          ...base,
          command: firstCommand,
          resolveContent: () => Promise.reject(new Error("must not resolve on replay")),
        });
        expect(replay).toEqual({
          kind: "duplicate",
          outcome: "created",
          current_blob_oid: firstBlob,
        });
        const mismatchedReplay = await ingestTrustedManagedReference({
          ...base,
          command: command("managed_sync_1", "tampered-revision", firstContent),
          resolveContent: () => Promise.reject(new Error("conflicting replay must not resolve")),
        });
        expect(mismatchedReplay).toEqual({
          kind: "conflict",
          reason_code: "managed_reference_operation_conflict",
        });
        const localEdit = Buffer.from("Local edit matching the remote candidate.\n", "utf8");
        writeFileSync(join(workspaceRoot, ...path.split("/")), localEdit);
        const localConflict = await ingestTrustedManagedReference({
          ...base,
          command: command("managed_sync_local_conflict", "2", localEdit, firstBlob),
          resolveContent: () => Promise.reject(new Error("dirty owned path must not resolve")),
        });
        expect(localConflict).toEqual({
          kind: "conflict",
          reason_code: "managed_reference_workspace_changed",
        });
        writeFileSync(join(workspaceRoot, ...path.split("/")), firstContent);
        expect(resolves).toBe(1);
        expect(frames).toHaveLength(1);
        expect(summaries).toEqual([[path]]);

        const revisionOnly = await ingestTrustedManagedReference({
          ...base,
          command: command("managed_sync_2", "2", firstContent, firstBlob),
          resolveContent: () => Promise.reject(new Error("unchanged content must not resolve")),
        });
        expect(revisionOnly).toEqual({ kind: "unchanged", current_blob_oid: firstBlob });
        expect(git(workspaceRoot, ["rev-parse", "HEAD"])).toBe(headAfterFirst);
        expect(frames).toHaveLength(1);
        expect(summaries).toEqual([[path]]);

        updateReferenceSummaries({
          workspaceRoot,
          summaries: [
            {
              path,
              status: "available",
              generated_at: "2026-09-07T00:01:00.000Z",
              source_blob_oid: firstBlob,
              summary: "Initial cloud snapshot.",
              read_paths: [path],
            },
          ],
          now,
        });
        const updatedContent = Buffer.from("Updated cloud snapshot.\n", "utf8");
        const updated = await ingestTrustedManagedReference({
          ...base,
          command: command("managed_sync_3", "3", updatedContent, firstBlob),
          resolveContent: () =>
            Promise.resolve({
              content: updatedContent,
              complete: () => Promise.resolve(),
              abort: () => Promise.resolve(),
            }),
        });
        expect(updated).toMatchObject({ kind: "updated" });
        expect(readViewerFile({ workspaceRoot, path }).content).toMatchObject({
          kind: "text",
          text: "Updated cloud snapshot.\n",
        });
        expect(readReferenceSummaryTargets({ workspaceRoot })).toMatchObject([
          { path, summary: { status: "stale", text: "Initial cloud snapshot." } },
        ]);
        expect(frames).toHaveLength(2);
        expect(summaries).toEqual([[path], [path]]);
        expect(
          store.db
            .prepare<
              [string],
              { accepted_revision_ref: string; side_effects_pending: number }
            >("SELECT accepted_revision_ref, side_effects_pending FROM managed_reference_sources WHERE source_ref = ?")
            .get("managed_ref_fixture"),
        ).toEqual({ accepted_revision_ref: "3", side_effects_pending: 0 });
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "keeps a first-sync stable-path collision conflicting across retries",
    async () => {
      await withIngestionFixture(async ({ store, workspaceRoot, events }) => {
        const content = Buffer.from("Existing independently owned reference.\n", "utf8");
        const path = "docs/reference/feishu-docx-conflict.txt";
        writeManagedReferenceSnapshot({ workspaceRoot, path, content, now });
        const relayProjectRef = createRelayProjectRef();
        const installation = { platform: "feishu", installation_ref: "installation_fixture" };
        const contentSha256 = `sha256:${createHash("sha256").update(content).digest("hex")}`;
        const command: TrustedManagedReferenceIngestionCommand = {
          protocol_version: 1,
          command_id: createIdempotencyKey(),
          operation_ref: "managed_sync_conflict",
          relay_project_ref: relayProjectRef,
          binding_ref: "binding_fixture",
          source: {
            source_ref: "managed_ref_conflict",
            adapter_key: "feishu_docx",
            installation,
            external_subject: {
              installation,
              subject_kind: "human",
              subject_ref: "open_id:owner_fixture",
            },
            reference_path: path,
          },
          remote_revision_ref: "1",
          content: {
            size_bytes: content.byteLength,
            sha256: contentSha256,
            media_type: "text/plain; charset=utf-8",
          },
          staged_upload: {
            upload_id: createRelayUploadRef(),
            file_name: "feishu-docx-conflict.txt",
            size_bytes: content.byteLength,
            sha256: contentSha256,
            media_type: "text/plain; charset=utf-8",
          },
          actor: {
            kind: "human",
            account_ref: createRelayAccountRef(),
            display_name: "Ada",
            membership: { relay_project_ref: relayProjectRef, label: "owner" },
            channel: "platform_document_sync",
            external_subject: {
              installation,
              subject_kind: "human",
              subject_ref: "open_id:owner_fixture",
            },
            binding_ref: "binding_fixture",
            verified_at: now().toISOString(),
          },
        };
        let resolves = 0;
        const ingest = () =>
          ingestTrustedManagedReference({
            store,
            workspaceRoot,
            events,
            command,
            resolveContent: () => {
              resolves += 1;
              return Promise.reject(new Error("path conflicts must not resolve staging"));
            },
            now,
          });

        await expect(ingest()).resolves.toEqual({
          kind: "conflict",
          reason_code: "managed_reference_path_conflict",
        });
        await expect(ingest()).resolves.toEqual({
          kind: "conflict",
          reason_code: "managed_reference_path_conflict",
        });
        expect(resolves).toBe(0);
        expect(
          store.db
            .prepare<
              [string],
              { count: number }
            >("SELECT COUNT(*) AS count FROM managed_reference_sources WHERE source_ref = ?")
            .get(command.source.source_ref),
        ).toEqual({ count: 0 });
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );

  it(
    "recovers a managed Reference operation after the Git commit but before Host checkpoint finalization",
    async () => {
      await withIngestionFixture(async ({ store, workspaceRoot, events }) => {
        const content = Buffer.from("Committed before restart.\n", "utf8");
        const contentSha256 = `sha256:${createHash("sha256").update(content).digest("hex")}`;
        const path = "docs/reference/feishu-docx-recovery.txt";
        const operationRef = "managed_sync_recovery";
        const sourceRef = "managed_ref_recovery";
        const timestamp = now().toISOString();
        store.db
          .prepare<[string, string, string, string, string, string, string]>(
            `
              INSERT INTO managed_reference_sources (
                source_ref, adapter_key, reference_path, pending_operation_ref,
                pending_revision_ref, pending_content_sha256, created_at, updated_at
              ) VALUES (?, 'feishu_docx', ?, ?, ?, ?, ?, ?)
            `,
          )
          .run(sourceRef, path, operationRef, "7", contentSha256, timestamp, timestamp);
        writeManagedReferenceSnapshot({ workspaceRoot, path, content, now });
        const relayProjectRef = createRelayProjectRef();
        const installation = { platform: "feishu", installation_ref: "installation_fixture" };
        const command: TrustedManagedReferenceIngestionCommand = {
          protocol_version: 1,
          command_id: createIdempotencyKey(),
          operation_ref: operationRef,
          relay_project_ref: relayProjectRef,
          binding_ref: "binding_fixture",
          source: {
            source_ref: sourceRef,
            adapter_key: "feishu_docx",
            installation,
            external_subject: {
              installation,
              subject_kind: "human",
              subject_ref: "open_id:owner_fixture",
            },
            reference_path: path,
          },
          remote_revision_ref: "7",
          content: {
            size_bytes: content.byteLength,
            sha256: contentSha256,
            media_type: "text/plain; charset=utf-8",
          },
          staged_upload: {
            upload_id: createRelayUploadRef(),
            file_name: "feishu-docx-recovery.txt",
            size_bytes: content.byteLength,
            sha256: contentSha256,
            media_type: "text/plain; charset=utf-8",
          },
          actor: {
            kind: "human",
            account_ref: createRelayAccountRef(),
            display_name: "Ada",
            membership: { relay_project_ref: relayProjectRef, label: "owner" },
            channel: "platform_document_sync",
            external_subject: {
              installation,
              subject_kind: "human",
              subject_ref: "open_id:owner_fixture",
            },
            binding_ref: "binding_fixture",
            verified_at: timestamp,
          },
        };
        const frames: string[] = [];
        events.subscribe((frame) => frames.push(frame));
        const recovered = await ingestTrustedManagedReference({
          store,
          workspaceRoot,
          events,
          command,
          resolveContent: () => Promise.reject(new Error("recovery must not resolve staging")),
          now,
        });
        expect(recovered).toMatchObject({ kind: "created" });
        expect(frames).toHaveLength(1);
        expect(
          store.db
            .prepare<
              [string],
              { accepted_revision_ref: string; pending_operation_ref: string | null }
            >("SELECT accepted_revision_ref, pending_operation_ref FROM managed_reference_sources WHERE source_ref = ?")
            .get(sourceRef),
        ).toEqual({ accepted_revision_ref: "7", pending_operation_ref: null });
      });
    },
    GIT_TEST_TIMEOUT_MS,
  );
});
