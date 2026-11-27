import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createActivityRef,
  createProjectId,
  createTaskId,
  createWorkflowInvocationRef,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  acquireCodexTaskSessionLock,
  createProviderFingerprint,
  markCodexTaskSessionArchived,
  openCodexDurableSession,
  openCodexTaskSession,
  readCodexSessionRecoveryEvidence,
  readCodexSessionArchiveIncident,
  recordCodexSessionArchiveFailure,
  recordCodexTaskSessionThread,
  writeCodexSessionRecoveryEvidence,
} from "./session-store.js";

function withTemporaryHome(run: (tuttiHome: string) => void): void {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-codex-session-store-"));
  try {
    run(tuttiHome);
  } finally {
    rmSync(tuttiHome, { recursive: true, force: true });
  }
}

describe("Codex task session store", () => {
  it("creates a private durable session and resumes it from the task index", () => {
    withTemporaryHome((tuttiHome) => {
      const projectId = createProjectId();
      const taskId = createTaskId();
      const compatibility = {
        codexVersion: "0.147.0",
        model: "gpt-5.2-codex",
        providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
      };
      const created = openCodexTaskSession({
        tuttiHome,
        projectId,
        taskId,
        compatibility,
        now: new Date("2026-08-20T00:00:00.000Z"),
      });
      const threaded = recordCodexTaskSessionThread(
        created,
        "thread-1",
        new Date("2026-08-20T00:01:00.000Z"),
      );
      const resumed = openCodexTaskSession({
        tuttiHome,
        projectId,
        taskId,
        compatibility,
        now: new Date("2026-08-20T00:02:00.000Z"),
      });

      expect(created.disposition).toBe("created");
      expect(resumed.disposition).toBe("resumed");
      expect(resumed.metadata.session_ref).toBe(threaded.metadata.session_ref);
      expect(resumed.metadata.thread_id).toBe("thread-1");
      expect(statSync(resumed.root).mode & 0o777).toBe(0o700);
      expect(statSync(resumed.codexHome).mode & 0o777).toBe(0o700);
      expect(statSync(resumed.metadataPath).mode & 0o777).toBe(0o600);
      expect(readFileSync(resumed.metadataPath, "utf8")).not.toContain("api-key");
    });
  });

  it("preserves an incompatible session and replaces the task index", () => {
    withTemporaryHome((tuttiHome) => {
      const projectId = createProjectId();
      const taskId = createTaskId();
      const first = openCodexTaskSession({
        tuttiHome,
        projectId,
        taskId,
        compatibility: {
          codexVersion: "0.147.0",
          model: "gpt-5.2-codex",
          providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
        },
      });
      const replacement = openCodexTaskSession({
        tuttiHome,
        projectId,
        taskId,
        compatibility: {
          codexVersion: "0.148.0",
          model: "gpt-5.2-codex",
          providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
        },
      });

      expect(replacement.disposition).toBe("replaced_incompatible");
      expect(replacement.metadata.session_ref).not.toBe(first.metadata.session_ref);
      expect(JSON.parse(readFileSync(first.metadataPath, "utf8"))).toMatchObject({
        lifecycle: "incompatible",
      });
    });
  });

  it("serializes turns with a process-owned session lock", () => {
    withTemporaryHome((tuttiHome) => {
      const session = openCodexTaskSession({
        tuttiHome,
        projectId: createProjectId(),
        taskId: createTaskId(),
        compatibility: {
          codexVersion: "0.147.0",
          model: "gpt-5.2-codex",
          providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
        },
      });
      const release = acquireCodexTaskSessionLock(session);
      expect(() => acquireCodexTaskSessionLock(session)).toThrow(/active turn owner/u);
      release();
      expect(() => {
        const releaseAgain = acquireCodexTaskSessionLock(session);
        releaseAgain();
      }).not.toThrow();
    });
  });

  it("archives metadata without deleting the durable home", () => {
    withTemporaryHome((tuttiHome) => {
      const session = openCodexTaskSession({
        tuttiHome,
        projectId: createProjectId(),
        taskId: createTaskId(),
        compatibility: {
          codexVersion: "0.147.0",
          model: "gpt-5.2-codex",
          providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
        },
      });
      const archived = markCodexTaskSessionArchived(session);
      expect(archived.metadata.lifecycle).toBe("archived");
      expect(statSync(archived.codexHome).isDirectory()).toBe(true);
    });
  });

  it("records archive failure as a private machine-local incident", () => {
    withTemporaryHome((tuttiHome) => {
      const session = openCodexTaskSession({
        tuttiHome,
        projectId: createProjectId(),
        taskId: createTaskId(),
        compatibility: {
          codexVersion: "0.147.0",
          model: "gpt-5.2-codex",
          providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
        },
      });

      recordCodexSessionArchiveFailure(session, new Date("2026-08-20T00:03:00.000Z"));

      expect(readCodexSessionArchiveIncident(session)).toEqual({
        version: 1,
        kind: "thread_archive_failed",
        occurred_at: "2026-08-20T00:03:00.000Z",
      });
      expect(statSync(join(session.root, "archive-incident.json")).mode & 0o777).toBe(0o600);
      expect(session.metadata.lifecycle).toBe("active");
    });
  });

  it("isolates durable Procedure sessions by workflow and kind", () => {
    withTemporaryHome((tuttiHome) => {
      const projectId = createProjectId();
      const workflowRef = createWorkflowInvocationRef();
      const compatibility = {
        codexVersion: "0.147.0",
        model: "gpt-5.2-codex",
        providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
      };
      const compile = openCodexDurableSession({
        tuttiHome,
        projectId,
        kind: "task_compile",
        ownerRef: workflowRef,
        compatibility,
      });
      const contextSync = openCodexDurableSession({
        tuttiHome,
        projectId,
        kind: "context_sync",
        ownerRef: workflowRef,
        compatibility,
      });
      const resumedCompile = openCodexDurableSession({
        tuttiHome,
        projectId,
        kind: "task_compile",
        ownerRef: workflowRef,
        compatibility,
      });

      expect(contextSync.metadata.session_ref).not.toBe(compile.metadata.session_ref);
      expect(resumedCompile.metadata.session_ref).toBe(compile.metadata.session_ref);
      expect(resumedCompile.disposition).toBe("resumed");
    });
  });

  it("persists bounded private recovery evidence for the owning activity", () => {
    withTemporaryHome((tuttiHome) => {
      const session = openCodexTaskSession({
        tuttiHome,
        projectId: createProjectId(),
        taskId: createTaskId(),
        compatibility: {
          codexVersion: "0.147.0",
          model: "gpt-5.2-codex",
          providerFingerprint: createProviderFingerprint({ providerKind: "openai" }),
        },
      });
      const activityRef = createActivityRef();
      writeCodexSessionRecoveryEvidence({
        session,
        ownerActivityRef: activityRef,
        evidence: {
          previous_agent_output: "not valid JSON",
          provider_output_failure: { kind: "malformed_json" },
        },
      });

      expect(readCodexSessionRecoveryEvidence(session)).toMatchObject({
        owner_activity_ref: activityRef,
        truncated: false,
        evidence: {
          previous_agent_output: "not valid JSON",
          provider_output_failure: { kind: "malformed_json" },
        },
      });
      expect(statSync(join(session.root, "recovery-evidence.json")).mode & 0o777).toBe(0o600);
    });
  });
});
