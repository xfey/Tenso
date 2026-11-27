import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import type { TrustedReferenceAttachmentIngestionCommand } from "@tutti/shared/schemas/internal";

import { readMainChatMessageWindow } from "../collaboration-state/index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { openHostProjectStore } from "../store/index.js";

import { ingestTrustedReferenceAttachment } from "./reference-attachments.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));
const fixedNow = () => new Date("2026-09-01T04:00:00.000Z");

function git(workspaceRoot: string, args: readonly string[]): void {
  const result = spawnSync("git", args, { cwd: workspaceRoot, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || "git command failed");
  }
}

function makeCommand(): TrustedReferenceAttachmentIngestionCommand {
  const installation = { platform: "feishu", installation_ref: "installation_fixture" };
  const relayProjectRef = createRelayProjectRef();
  const accountRef = createRelayAccountRef();
  const externalSubject = {
    installation,
    subject_kind: "human" as const,
    subject_ref: "open_id:owner_fixture",
  };
  return {
    protocol_version: 1,
    command_id: createIdempotencyKey(),
    relay_project_ref: relayProjectRef,
    binding_ref: "binding_fixture",
    receipt: {
      receipt_key: "attachment_receipt_fixture",
      installation,
      external_event_ref: "attachment_event_fixture",
      event_kind: "attachment",
      received_at: "2026-09-01T03:59:59.000Z",
      attempt: 1,
    },
    actor: {
      kind: "human",
      account_ref: accountRef,
      display_name: "Ada",
      membership: { relay_project_ref: relayProjectRef, label: "owner" },
      channel: "platform_chat",
      external_subject: externalSubject,
      binding_ref: "binding_fixture",
      verified_at: "2026-09-01T03:59:59.000Z",
    },
    source: {
      locator: {
        conversation: { installation, conversation_ref: "chat_fixture" },
        message_ref: "attachment_message_fixture",
      },
      author: { external_subject: externalSubject },
      attachment: {
        attachment_ref: `attachment:${"a".repeat(64)}`,
        attachment_kind: "file",
        file_name: "brief.txt",
        media_type: "text/plain",
        declared_size_bytes: 5,
      },
      external_created_at: "2026-09-01T03:59:58.000Z",
      observed_at: "2026-09-01T03:59:59.000Z",
      adapter_version: "feishu-sdk-1.73.0",
    },
    staged_upload: {
      upload_id: createRelayUploadRef(),
      file_name: "brief.txt",
      size_bytes: 5,
      sha256: "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      media_type: "text/plain",
    },
  };
}

describe("trusted Feishu Reference attachment ingestion", () => {
  it("checks replay before content resolution and reuses existing Reference side effects", async () => {
    const root = mkdtempSync(join(tmpdir(), "tutti-reference-attachment-"));
    const workspaceRoot = join(root, "workspace");
    mkdirSync(workspaceRoot, { recursive: true });
    git(workspaceRoot, ["init", "--initial-branch=tutti/mainline"]);
    git(workspaceRoot, ["config", "user.name", "Tutti Test"]);
    git(workspaceRoot, ["config", "user.email", "test@tutti.local"]);
    writeFileSync(join(workspaceRoot, "README.md"), "# Fixture\n", "utf8");
    git(workspaceRoot, ["add", "README.md"]);
    git(workspaceRoot, ["commit", "-m", "Initial fixture"]);
    const store = openHostProjectStore({
      localStoreRoot: join(root, "store"),
      projectId: createProjectId(),
      migrationsDirectory,
      now: fixedNow,
    });
    const events = new WorkspaceEventBus({ now: fixedNow });
    const command = makeCommand();
    let resolves = 0;
    let completes = 0;
    let aborts = 0;
    const scratchpad: string[] = [];
    const summaries: string[][] = [];
    const options = {
      store,
      workspaceRoot,
      events,
      command,
      resolveContent: () => {
        resolves += 1;
        return Promise.resolve({
          content: Buffer.from("hello"),
          complete: () => {
            completes += 1;
            return Promise.resolve();
          },
          abort: () => {
            aborts += 1;
            return Promise.resolve();
          },
        });
      },
      scratchpadSource: { notify: (message: { id: string }) => scratchpad.push(message.id) },
      referenceSummaries: { start: (paths: string[]) => summaries.push(paths) },
      now: fixedNow,
    };
    try {
      const created = await ingestTrustedReferenceAttachment(options);
      const replay = await ingestTrustedReferenceAttachment(options);

      expect(created).toMatchObject({ kind: "created" });
      expect(replay).toEqual({
        kind: "duplicate",
        message_id: created.kind === "created" ? created.message_id : "unreachable",
      });
      expect({ resolves, completes, aborts }).toEqual({ resolves: 1, completes: 1, aborts: 0 });
      expect(readFileSync(join(workspaceRoot, "docs/reference/files/brief.txt"), "utf8")).toBe(
        "hello",
      );
      expect(readMainChatMessageWindow(store.db, { limit: 10 }).items).toHaveLength(1);
      expect(scratchpad).toHaveLength(1);
      expect(summaries).toEqual([["docs/reference/files/brief.txt"]]);

      const unavailableCommand = makeCommand();
      unavailableCommand.source.locator.message_ref = "attachment_message_unavailable";
      unavailableCommand.receipt.receipt_key = "attachment_receipt_unavailable";
      unavailableCommand.receipt.external_event_ref = "attachment_event_unavailable";
      await expect(
        ingestTrustedReferenceAttachment({
          store,
          workspaceRoot,
          events,
          command: unavailableCommand,
          resolveContent: () => Promise.reject(new Error("staged object unavailable")),
          now: fixedNow,
        }),
      ).resolves.toEqual({
        kind: "host_unavailable",
        retryable: true,
        reason_code: "attachment_stage_unavailable",
      });
      expect(readMainChatMessageWindow(store.db, { limit: 10 }).items).toHaveLength(1);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000); // Real Git checkpointing, matching the adjacent reference lifecycle tests.
});
