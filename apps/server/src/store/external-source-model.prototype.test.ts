import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createActivityRef,
  createMessageId,
  createProjectId,
  createWorkflowInvocationRef,
  type MessageId,
} from "@tutti/shared/ids";

import {
  openHostProjectStore,
  withHostStoreTransaction,
  type HostProjectStore,
  type SqliteDatabase,
} from "./index.js";

const now = () => new Date("2026-08-25T00:00:00.000Z");

const expandedMessagesPrototypeSql = `
  ALTER TABLE messages ADD COLUMN external_platform TEXT;
  ALTER TABLE messages ADD COLUMN external_installation_ref TEXT;
  ALTER TABLE messages ADD COLUMN external_conversation_ref TEXT;
  ALTER TABLE messages ADD COLUMN external_message_ref TEXT;
  ALTER TABLE messages ADD COLUMN external_revision_ref TEXT;
  ALTER TABLE messages ADD COLUMN external_updated_at TEXT;
  ALTER TABLE messages ADD COLUMN external_deleted_at TEXT;

  CREATE UNIQUE INDEX prototype_messages_external_identity
    ON messages (
      external_platform,
      external_installation_ref,
      external_message_ref
    )
    WHERE external_platform IS NOT NULL;
`;

const independentConversationSourcesPrototypeSql = `
  CREATE TABLE conversation_sources (
    source_id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    installation_ref TEXT NOT NULL,
    conversation_ref TEXT NOT NULL,
    external_message_ref TEXT NOT NULL,
    normalized_body TEXT NOT NULL,
    external_created_at TEXT NOT NULL,
    accepted_at TEXT NOT NULL,
    UNIQUE (platform, installation_ref, external_message_ref)
  );
`;

type ExternalSourceIdentity = {
  platform: string;
  installationRef: string;
  conversationRef: string;
  externalMessageRef: string;
};

function withPrototypeStore(run: (store: HostProjectStore) => void): void {
  const root = mkdtempSync(join(tmpdir(), "tutti-external-source-prototype-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    now,
  });
  try {
    run(store);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function insertMainChatMessage(
  db: SqliteDatabase,
  input: { body: string; createdAt: string; messageId?: MessageId },
): MessageId {
  const messageId = input.messageId ?? createMessageId();
  db.prepare<[MessageId, string, string], never>(
    `
      INSERT INTO messages (
        id,
        scope_kind,
        author_kind,
        author_ref,
        author_display_name,
        message_kind,
        body,
        created_at
      )
      VALUES (?, 'main_chat', 'human', 'relay_account_fixture', 'Ada', 'user_text', ?, ?)
    `,
  ).run(messageId, input.body, input.createdAt);

  return messageId;
}

function createActiveTaskCompileContext(db: SqliteDatabase): string {
  const workflowRef = createWorkflowInvocationRef();
  db.prepare<[string, string, string, string, string, string, string, string, string], never>(
    `
      INSERT INTO active_task_compile_context (
        id,
        workflow_ref,
        captured_by_activity_ref,
        submitted_at,
        topic,
        background_summary,
        current_consensus_json,
        open_questions_json,
        task_changes_json,
        scratchpad_updated_at
      )
      VALUES ('current', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    workflowRef,
    createActivityRef(),
    "2026-08-25T00:00:00.000Z",
    "Prototype",
    "Compare source models",
    "[]",
    "[]",
    "[]",
    "2026-08-25T00:00:00.000Z",
  );
  return workflowRef;
}

function freezeMessage(
  db: SqliteDatabase,
  input: { messageId: MessageId; createdAt: string },
): string {
  const workflowRef = createActiveTaskCompileContext(db);
  db.prepare<[string, MessageId, string], never>(
    `
      INSERT INTO active_task_compile_context_sources (
        workflow_ref,
        message_id,
        created_at
      )
      VALUES (?, ?, ?)
    `,
  ).run(workflowRef, input.messageId, input.createdAt);
  return workflowRef;
}

function readFrozenBody(db: SqliteDatabase, workflowRef: string): string | undefined {
  return db
    .prepare<[string], { body: string }>(
      `
        SELECT messages.body
        FROM active_task_compile_context_sources
        JOIN messages ON messages.id = active_task_compile_context_sources.message_id
        WHERE active_task_compile_context_sources.workflow_ref = ?
      `,
    )
    .get(workflowRef)?.body;
}

function ingestCompatibleExternalSource(
  db: SqliteDatabase,
  input: ExternalSourceIdentity & {
    body: string;
    externalCreatedAt: string;
    acceptedAt: string;
    revisionRef: string;
  },
): { disposition: "created" | "duplicate"; messageId: MessageId } {
  return withHostStoreTransaction(db, (tx) => {
    const existing = tx
      .prepare<[string, string, string], { message_id: MessageId }>(
        `
          SELECT message_id
          FROM external_source_mappings
          WHERE platform = ?
            AND installation_ref = ?
            AND external_message_ref = ?
        `,
      )
      .get(input.platform, input.installationRef, input.externalMessageRef);
    if (existing !== undefined) {
      return { disposition: "duplicate", messageId: existing.message_id };
    }

    const messageId = insertMainChatMessage(tx, {
      body: input.body,
      createdAt: input.acceptedAt,
    });
    tx.prepare<
      [
        string,
        string,
        string,
        string,
        MessageId,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ],
      never
    >(
      `
        INSERT INTO external_source_mappings (
          platform,
          installation_ref,
          conversation_ref,
          external_message_ref,
          message_id,
          binding_ref,
          receipt_key,
          external_subject_ref,
          author_account_ref,
          author_display_name,
          external_created_at,
          accepted_at,
          initial_revision_ref,
          initial_observed_at,
          content_sha256,
          adapter_version,
          latest_revision_ref,
          latest_external_updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      input.platform,
      input.installationRef,
      input.conversationRef,
      input.externalMessageRef,
      messageId,
      "binding_prototype",
      `receipt_${input.externalMessageRef}`,
      "subject_prototype",
      "relay_account_fixture",
      "Ada",
      input.externalCreatedAt,
      input.acceptedAt,
      input.revisionRef,
      input.acceptedAt,
      `sha256:${"a".repeat(64)}`,
      "prototype",
      input.revisionRef,
      input.externalCreatedAt,
    );
    tx.prepare<[string, string, string, string, string, string, string, string], never>(
      `
        INSERT INTO external_source_revision_observations (
          platform,
          installation_ref,
          external_message_ref,
          revision_ref,
          observation_kind,
          content_sha256,
          external_updated_at,
          observed_at,
          adapter_version
        )
        VALUES (?, ?, ?, ?, 'created', ?, ?, ?, ?)
      `,
    ).run(
      input.platform,
      input.installationRef,
      input.externalMessageRef,
      input.revisionRef,
      `sha256:${"a".repeat(64)}`,
      input.externalCreatedAt,
      input.acceptedAt,
      "prototype",
    );

    return { disposition: "created", messageId };
  });
}

function observeCompatibleExternalRevision(
  db: SqliteDatabase,
  input: ExternalSourceIdentity & {
    revisionRef: string;
    externalUpdatedAt: string;
    observedAt: string;
    kind: "edited" | "deleted";
    normalizedBody?: string;
  },
): { disposition: "recorded" | "duplicate" | "stale_revision"; messageId: MessageId } {
  return withHostStoreTransaction(db, (tx) => {
    const mapping = tx
      .prepare<
        [string, string, string],
        {
          message_id: MessageId;
          latest_revision_ref: string;
          latest_external_updated_at: string;
        }
      >(
        `
          SELECT message_id, latest_revision_ref, latest_external_updated_at
          FROM external_source_mappings
          WHERE platform = ?
            AND installation_ref = ?
            AND external_message_ref = ?
        `,
      )
      .get(input.platform, input.installationRef, input.externalMessageRef);
    if (mapping === undefined) {
      throw new Error("prototype source mapping is missing");
    }
    if (mapping.latest_revision_ref === input.revisionRef) {
      return { disposition: "duplicate", messageId: mapping.message_id };
    }
    if (input.externalUpdatedAt <= mapping.latest_external_updated_at) {
      return { disposition: "stale_revision", messageId: mapping.message_id };
    }

    tx.prepare<
      [string, string, string, string, string, string | null, string, string, string],
      never
    >(
      `
        INSERT INTO external_source_revision_observations (
          platform,
          installation_ref,
          external_message_ref,
          revision_ref,
          observation_kind,
          content_sha256,
          external_updated_at,
          observed_at,
          adapter_version
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      input.platform,
      input.installationRef,
      input.externalMessageRef,
      input.revisionRef,
      input.kind,
      input.normalizedBody === undefined ? null : `sha256:${"b".repeat(64)}`,
      input.externalUpdatedAt,
      input.observedAt,
      "prototype",
    );
    tx.prepare<[string, string, string | null, string, string, string], never>(
      `
        UPDATE external_source_mappings
        SET latest_revision_ref = ?,
            latest_external_updated_at = ?,
            external_deleted_at = ?
        WHERE platform = ?
          AND installation_ref = ?
          AND external_message_ref = ?
      `,
    ).run(
      input.revisionRef,
      input.externalUpdatedAt,
      input.kind === "deleted" ? input.externalUpdatedAt : null,
      input.platform,
      input.installationRef,
      input.externalMessageRef,
    );

    return { disposition: "recorded", messageId: mapping.message_id };
  });
}

describe("external conversation source data model prototypes", () => {
  it("shows why adding mutable external fields directly to messages breaks frozen evidence", () => {
    withPrototypeStore(({ db }) => {
      db.exec(expandedMessagesPrototypeSql);
      const createdAt = "2026-08-25T01:00:00.000Z";
      const messageId = insertMainChatMessage(db, { body: "Original decision", createdAt });
      db.prepare<[string, string, string, string, string, MessageId], never>(
        `
          UPDATE messages
          SET external_platform = ?,
              external_installation_ref = ?,
              external_conversation_ref = ?,
              external_message_ref = ?,
              external_revision_ref = ?
          WHERE id = ?
        `,
      ).run("feishu", "installation_a", "chat_a", "message_a", "revision_1", messageId);

      const duplicateMessageId = insertMainChatMessage(db, {
        body: "Duplicate delivery",
        createdAt: "2026-08-25T01:00:01.000Z",
      });
      expect(() =>
        db
          .prepare<[string, string, string, string, MessageId], never>(
            `
              UPDATE messages
              SET external_platform = ?,
                  external_installation_ref = ?,
                  external_conversation_ref = ?,
                  external_message_ref = ?
              WHERE id = ?
            `,
          )
          .run("feishu", "installation_a", "chat_a", "message_a", duplicateMessageId),
      ).toThrow(/UNIQUE constraint failed/iu);

      const workflowRef = freezeMessage(db, { messageId, createdAt });
      db.prepare<[string, string, string, MessageId], never>(
        `
          UPDATE messages
          SET body = ?, external_revision_ref = ?, external_updated_at = ?
          WHERE id = ?
        `,
      ).run("Edited decision", "revision_2", "2026-08-25T01:10:00.000Z", messageId);

      expect(readFrozenBody(db, workflowRef)).toBe("Edited decision");
      db.prepare<[MessageId], never>("DELETE FROM messages WHERE id = ?").run(messageId);
      expect(
        db
          .prepare<
            [string],
            { count: number }
          >("SELECT COUNT(*) AS count FROM active_task_compile_context_sources WHERE workflow_ref = ?")
          .get(workflowRef)?.count,
      ).toBe(0);
    });
  });

  it("shows that independent conversation_sources require a cross-cutting source-ref migration", () => {
    withPrototypeStore(({ db }) => {
      db.exec(independentConversationSourcesPrototypeSql);
      db.prepare<[string, string, string, string, string, string, string, string], never>(
        `
          INSERT INTO conversation_sources (
            source_id,
            platform,
            installation_ref,
            conversation_ref,
            external_message_ref,
            normalized_body,
            external_created_at,
            accepted_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `,
      ).run(
        "source_external_a",
        "feishu",
        "installation_a",
        "chat_a",
        "message_a",
        "Independent source",
        "2026-08-25T02:00:00.000Z",
        "2026-08-25T02:00:01.000Z",
      );
      const workflowRef = createActiveTaskCompileContext(db);

      expect(() =>
        db
          .prepare<[string, string, string], never>(
            `
              INSERT INTO active_task_compile_context_sources (
                workflow_ref,
                message_id,
                created_at
              )
              VALUES (?, ?, ?)
            `,
          )
          .run(workflowRef, "source_external_a", "2026-08-25T02:00:01.000Z"),
      ).toThrow(/Task Compile Context source must be a main-chat message/iu);
    });
  });

  it("keeps one immutable message evidence row while appending edit and delete observations", () => {
    withPrototypeStore(({ db }) => {
      const identity: ExternalSourceIdentity = {
        platform: "feishu",
        installationRef: "installation_a",
        conversationRef: "chat_a",
        externalMessageRef: "message_a",
      };
      const created = ingestCompatibleExternalSource(db, {
        ...identity,
        body: "Ship the small onboarding flow",
        externalCreatedAt: "2026-08-25T03:00:00.000Z",
        acceptedAt: "2026-08-25T03:00:02.000Z",
        revisionRef: "revision_1",
      });
      const duplicate = ingestCompatibleExternalSource(db, {
        ...identity,
        body: "Duplicate payload must not replace evidence",
        externalCreatedAt: "2026-08-25T03:00:00.000Z",
        acceptedAt: "2026-08-25T03:00:03.000Z",
        revisionRef: "revision_1",
      });
      expect(duplicate).toEqual({ disposition: "duplicate", messageId: created.messageId });
      expect(
        db.prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM messages").get()?.count,
      ).toBe(1);

      const workflowRef = freezeMessage(db, {
        messageId: created.messageId,
        createdAt: "2026-08-25T03:00:02.000Z",
      });
      const edited = observeCompatibleExternalRevision(db, {
        ...identity,
        kind: "edited",
        revisionRef: "revision_2",
        normalizedBody: "Ship the onboarding and migration flow",
        externalUpdatedAt: "2026-08-25T03:05:00.000Z",
        observedAt: "2026-08-25T03:05:01.000Z",
      });
      expect(edited).toEqual({ disposition: "recorded", messageId: created.messageId });
      expect(readFrozenBody(db, workflowRef)).toBe("Ship the small onboarding flow");
      expect(() =>
        db
          .prepare<[string, MessageId], never>("UPDATE messages SET body = ? WHERE id = ?")
          .run("Implicit rewrite", created.messageId),
      ).toThrow(/evidence is immutable/iu);

      const stale = observeCompatibleExternalRevision(db, {
        ...identity,
        kind: "edited",
        revisionRef: "revision_stale",
        normalizedBody: "Stale edit",
        externalUpdatedAt: "2026-08-25T03:04:00.000Z",
        observedAt: "2026-08-25T03:06:00.000Z",
      });
      expect(stale).toEqual({ disposition: "stale_revision", messageId: created.messageId });

      const deleted = observeCompatibleExternalRevision(db, {
        ...identity,
        kind: "deleted",
        revisionRef: "revision_3",
        externalUpdatedAt: "2026-08-25T03:10:00.000Z",
        observedAt: "2026-08-25T03:10:01.000Z",
      });
      expect(deleted).toEqual({ disposition: "recorded", messageId: created.messageId });
      expect(() =>
        db.prepare<[MessageId], never>("DELETE FROM messages WHERE id = ?").run(created.messageId),
      ).toThrow(/FOREIGN KEY constraint failed/iu);
      expect(readFrozenBody(db, workflowRef)).toBe("Ship the small onboarding flow");

      const internalMessageId = insertMainChatMessage(db, {
        body: "Independent Tenso Chat remains valid",
        createdAt: "2026-08-25T03:20:00.000Z",
      });
      expect(
        db
          .prepare<
            [MessageId],
            { count: number }
          >("SELECT COUNT(*) AS count FROM external_source_mappings WHERE message_id = ?")
          .get(internalMessageId)?.count,
      ).toBe(0);
    });
  });

  it("uses Host acceptance order for cursors while retaining external time for audit", () => {
    withPrototypeStore(({ db }) => {
      const first = ingestCompatibleExternalSource(db, {
        platform: "feishu",
        installationRef: "installation_a",
        conversationRef: "chat_a",
        externalMessageRef: "message_first",
        body: "Delivered first",
        externalCreatedAt: "2026-08-25T04:10:00.000Z",
        acceptedAt: "2026-08-25T04:20:00.000Z",
        revisionRef: "revision_1",
      });
      const delayed = ingestCompatibleExternalSource(db, {
        platform: "feishu",
        installationRef: "installation_a",
        conversationRef: "chat_a",
        externalMessageRef: "message_delayed",
        body: "Created earlier but delivered later",
        externalCreatedAt: "2026-08-25T04:00:00.000Z",
        acceptedAt: "2026-08-25T04:21:00.000Z",
        revisionRef: "revision_1",
      });

      expect(
        db
          .prepare<[string, string, MessageId], { id: MessageId }>(
            `
              SELECT id
              FROM messages
              WHERE created_at > ? OR (created_at = ? AND id > ?)
              ORDER BY created_at ASC, id ASC
            `,
          )
          .all("2026-08-25T04:20:00.000Z", "2026-08-25T04:20:00.000Z", first.messageId)
          .map((row) => row.id),
      ).toEqual([delayed.messageId]);
      expect(
        db
          .prepare<
            [MessageId],
            { external_created_at: string }
          >("SELECT external_created_at FROM external_source_mappings WHERE message_id = ?")
          .get(delayed.messageId)?.external_created_at,
      ).toBe("2026-08-25T04:00:00.000Z");
    });
  });
});
