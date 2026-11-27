import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import type { ActivityRef, ProjectId, TaskId } from "@tutti/shared/ids";

export type CodexSessionLifecycle = "active" | "archived" | "incompatible";
export type CodexSessionKind =
  | "formal_task_run"
  | "task_compile"
  | "project_context_bootstrap"
  | "context_sync";

export type CodexSessionMetadata = {
  version: 1;
  session_ref: string;
  kind: CodexSessionKind;
  owner_ref: string;
  thread_id?: string;
  codex_version: string;
  model: string;
  provider_fingerprint: string;
  lifecycle: CodexSessionLifecycle;
  created_at: string;
  last_used_at: string;
};

export type CodexDurableSession = {
  root: string;
  codexHome: string;
  metadataPath: string;
  metadata: CodexSessionMetadata;
  disposition: "created" | "resumed" | "replaced_incompatible";
};

export type CodexTaskSession = CodexDurableSession;

export type CodexTaskSessionCompatibility = {
  codexVersion: string;
  model: string;
  providerFingerprint: string;
};

const SESSION_METADATA_FILE = "metadata.json";
const SESSION_RECOVERY_EVIDENCE_FILE = "recovery-evidence.json";
const SESSION_ARCHIVE_INCIDENT_FILE = "archive-incident.json";
const SESSION_CODEX_HOME_DIRECTORY = "codex-home";
const SESSION_LOCK_FILE = ".turn.lock";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ensurePrivateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

function writePrivateJson(path: string, value: unknown): void {
  ensurePrivateDirectory(dirname(path));
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(temporaryPath, 0o600);
  renameSync(temporaryPath, path);
  chmodSync(path, 0o600);
}

function readJson(path: string): unknown {
  if (!existsSync(path)) {
    return null;
  }
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function parseMetadata(value: unknown): CodexSessionMetadata | null {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.session_ref !== "string" ||
    (value.kind !== "formal_task_run" &&
      value.kind !== "task_compile" &&
      value.kind !== "project_context_bootstrap" &&
      value.kind !== "context_sync") ||
    typeof value.owner_ref !== "string" ||
    (value.thread_id !== undefined && typeof value.thread_id !== "string") ||
    typeof value.codex_version !== "string" ||
    typeof value.model !== "string" ||
    typeof value.provider_fingerprint !== "string" ||
    (value.lifecycle !== "active" &&
      value.lifecycle !== "archived" &&
      value.lifecycle !== "incompatible") ||
    typeof value.created_at !== "string" ||
    typeof value.last_used_at !== "string"
  ) {
    return null;
  }

  return value as CodexSessionMetadata;
}

function codexSessionsRoot(tuttiHome: string, projectId: ProjectId): string {
  return join(tuttiHome, "projects", projectId, "codex-sessions");
}

function ownerIndexPath(
  tuttiHome: string,
  projectId: ProjectId,
  kind: CodexSessionKind,
  ownerRef: string,
): string {
  return kind === "formal_task_run"
    ? join(codexSessionsRoot(tuttiHome, projectId), "task-index", `${ownerRef}.json`)
    : join(codexSessionsRoot(tuttiHome, projectId), "procedure-index", kind, `${ownerRef}.json`);
}

function sessionRoot(tuttiHome: string, projectId: ProjectId, sessionRef: string): string {
  return join(codexSessionsRoot(tuttiHome, projectId), sessionRef);
}

function compatible(
  metadata: CodexSessionMetadata,
  expected: CodexTaskSessionCompatibility,
): boolean {
  return (
    metadata.lifecycle !== "incompatible" &&
    metadata.codex_version === expected.codexVersion &&
    metadata.model === expected.model &&
    metadata.provider_fingerprint === expected.providerFingerprint
  );
}

function createSession(input: {
  tuttiHome: string;
  projectId: ProjectId;
  kind: CodexSessionKind;
  ownerRef: string;
  compatibility: CodexTaskSessionCompatibility;
  now: Date;
  disposition: CodexTaskSession["disposition"];
}): CodexDurableSession {
  const sessionRef = `codex-session-${randomUUID()}`;
  const root = sessionRoot(input.tuttiHome, input.projectId, sessionRef);
  const codexHome = join(root, SESSION_CODEX_HOME_DIRECTORY);
  ensurePrivateDirectory(codexSessionsRoot(input.tuttiHome, input.projectId));
  ensurePrivateDirectory(root);
  ensurePrivateDirectory(codexHome);
  const timestamp = input.now.toISOString();
  const metadata: CodexSessionMetadata = {
    version: 1,
    session_ref: sessionRef,
    kind: input.kind,
    owner_ref: input.ownerRef,
    codex_version: input.compatibility.codexVersion,
    model: input.compatibility.model,
    provider_fingerprint: input.compatibility.providerFingerprint,
    lifecycle: "active",
    created_at: timestamp,
    last_used_at: timestamp,
  };
  const metadataPath = join(root, SESSION_METADATA_FILE);
  writePrivateJson(metadataPath, metadata);
  writePrivateJson(ownerIndexPath(input.tuttiHome, input.projectId, input.kind, input.ownerRef), {
    version: 1,
    kind: input.kind,
    owner_ref: input.ownerRef,
    session_ref: sessionRef,
  });
  return {
    root,
    codexHome,
    metadataPath,
    metadata,
    disposition: input.disposition,
  };
}

export function createProviderFingerprint(input: {
  providerKind: "openai";
  apiBaseUrl?: string;
}): string {
  const canonical = JSON.stringify({
    provider_kind: input.providerKind,
    api_base_url: input.apiBaseUrl?.trim() || "https://api.openai.com/v1",
  });
  return `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
}

/** Idle native provider cutover only. Preserve history, but never reuse old Threads. */
export function retireProjectCodexSessions(tuttiHome: string, projectId: ProjectId): void {
  const root = codexSessionsRoot(tuttiHome, projectId);
  if (existsSync(root)) renameSync(root, `${root}-retired-${randomUUID()}`);
}

export function openCodexDurableSession(input: {
  tuttiHome: string;
  projectId: ProjectId;
  kind: CodexSessionKind;
  ownerRef: string;
  compatibility: CodexTaskSessionCompatibility;
  now?: Date;
}): CodexDurableSession {
  const now = input.now ?? new Date();
  const indexValue = readJson(
    ownerIndexPath(input.tuttiHome, input.projectId, input.kind, input.ownerRef),
  );
  if (
    isRecord(indexValue) &&
    indexValue.version === 1 &&
    indexValue.kind === input.kind &&
    indexValue.owner_ref === input.ownerRef &&
    typeof indexValue.session_ref === "string"
  ) {
    const root = sessionRoot(input.tuttiHome, input.projectId, indexValue.session_ref);
    const metadataPath = join(root, SESSION_METADATA_FILE);
    const metadata = parseMetadata(readJson(metadataPath));
    if (
      metadata !== null &&
      metadata.kind === input.kind &&
      metadata.owner_ref === input.ownerRef
    ) {
      if (compatible(metadata, input.compatibility)) {
        ensurePrivateDirectory(root);
        const codexHome = join(root, SESSION_CODEX_HOME_DIRECTORY);
        ensurePrivateDirectory(codexHome);
        const updatedMetadata: CodexSessionMetadata = {
          ...metadata,
          last_used_at: now.toISOString(),
        };
        writePrivateJson(metadataPath, updatedMetadata);
        return {
          root,
          codexHome,
          metadataPath,
          metadata: updatedMetadata,
          disposition: "resumed",
        };
      }

      writePrivateJson(metadataPath, {
        ...metadata,
        lifecycle: "incompatible",
        last_used_at: now.toISOString(),
      } satisfies CodexSessionMetadata);
      return createSession({
        ...input,
        now,
        disposition: "replaced_incompatible",
      });
    }
  }

  return createSession({ ...input, now, disposition: "created" });
}

export function openCodexTaskSession(input: {
  tuttiHome: string;
  projectId: ProjectId;
  taskId: TaskId;
  compatibility: CodexTaskSessionCompatibility;
  now?: Date;
}): CodexTaskSession {
  return openCodexDurableSession({
    tuttiHome: input.tuttiHome,
    projectId: input.projectId,
    kind: "formal_task_run",
    ownerRef: input.taskId,
    compatibility: input.compatibility,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
}

export type CodexSessionRecoveryEvidence = {
  version: 1;
  owner_activity_ref: ActivityRef;
  updated_at: string;
  truncated: boolean;
  evidence: Record<string, unknown>;
};

const MAX_RECOVERY_EVIDENCE_BYTES = 64 * 1024;

function recoveryEvidencePath(session: CodexDurableSession): string {
  return join(session.root, SESSION_RECOVERY_EVIDENCE_FILE);
}

export function writeCodexSessionRecoveryEvidence(input: {
  session: CodexDurableSession;
  ownerActivityRef: ActivityRef;
  evidence: Record<string, unknown>;
  now?: Date;
}): CodexSessionRecoveryEvidence {
  const serialized = JSON.stringify(input.evidence);
  const exceedsLimit = Buffer.byteLength(serialized, "utf8") > MAX_RECOVERY_EVIDENCE_BYTES;
  const record: CodexSessionRecoveryEvidence = {
    version: 1,
    owner_activity_ref: input.ownerActivityRef,
    updated_at: (input.now ?? new Date()).toISOString(),
    truncated: exceedsLimit,
    evidence: exceedsLimit
      ? {
          bounded_original_json: Buffer.from(serialized, "utf8")
            .subarray(0, MAX_RECOVERY_EVIDENCE_BYTES)
            .toString("utf8"),
          truncation_notice: "Recovery evidence exceeded the machine-local byte limit.",
        }
      : input.evidence,
  };
  writePrivateJson(recoveryEvidencePath(input.session), record);
  return record;
}

export function readCodexSessionRecoveryEvidence(
  session: CodexDurableSession,
): CodexSessionRecoveryEvidence | null {
  const value = readJson(recoveryEvidencePath(session));
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.owner_activity_ref !== "string" ||
    typeof value.updated_at !== "string" ||
    typeof value.truncated !== "boolean" ||
    !isRecord(value.evidence)
  ) {
    return null;
  }
  return value as CodexSessionRecoveryEvidence;
}

export function updateCodexTaskSession(
  session: CodexDurableSession,
  update: (metadata: CodexSessionMetadata) => CodexSessionMetadata,
): CodexDurableSession {
  const current = parseMetadata(readJson(session.metadataPath));
  if (current === null || current.session_ref !== session.metadata.session_ref) {
    throw new Error("Codex task session metadata is unavailable or invalid.");
  }
  const next = update(current);
  if (
    next.session_ref !== current.session_ref ||
    next.kind !== current.kind ||
    next.owner_ref !== current.owner_ref
  ) {
    throw new Error("Codex task session identity cannot change.");
  }
  writePrivateJson(session.metadataPath, next);
  return { ...session, metadata: next };
}

export function recordCodexTaskSessionThread(
  session: CodexDurableSession,
  threadId: string,
  now: Date = new Date(),
): CodexDurableSession {
  return updateCodexTaskSession(session, (metadata) => {
    if (metadata.thread_id !== undefined && metadata.thread_id !== threadId) {
      throw new Error("Codex task session thread identity cannot change.");
    }
    return {
      ...metadata,
      thread_id: threadId,
      lifecycle: "active",
      last_used_at: now.toISOString(),
    };
  });
}

export function markCodexTaskSessionArchived(
  session: CodexDurableSession,
  now: Date = new Date(),
): CodexDurableSession {
  return updateCodexTaskSession(session, (metadata) => ({
    ...metadata,
    lifecycle: "archived",
    last_used_at: now.toISOString(),
  }));
}

export type CodexSessionArchiveIncident = {
  version: 1;
  kind: "thread_archive_failed";
  occurred_at: string;
};

export function recordCodexSessionArchiveFailure(
  session: CodexDurableSession,
  now: Date = new Date(),
): CodexSessionArchiveIncident {
  const incident: CodexSessionArchiveIncident = {
    version: 1,
    kind: "thread_archive_failed",
    occurred_at: now.toISOString(),
  };
  writePrivateJson(join(session.root, SESSION_ARCHIVE_INCIDENT_FILE), incident);
  return incident;
}

export function readCodexSessionArchiveIncident(
  session: CodexDurableSession,
): CodexSessionArchiveIncident | null {
  const value = readJson(join(session.root, SESSION_ARCHIVE_INCIDENT_FILE));
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    value.kind !== "thread_archive_failed" ||
    typeof value.occurred_at !== "string"
  ) {
    return null;
  }
  return value as CodexSessionArchiveIncident;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireCodexTaskSessionLock(session: CodexDurableSession): () => void {
  const lockPath = join(session.root, SESSION_LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const descriptor = openSync(lockPath, "wx", 0o600);
      writeFileSync(
        descriptor,
        `${JSON.stringify({ version: 1, owner_pid: process.pid, created_at: new Date().toISOString() })}\n`,
        "utf8",
      );
      closeSync(descriptor);
      let released = false;
      return () => {
        if (released) {
          return;
        }
        released = true;
        try {
          unlinkSync(lockPath);
        } catch {
          // Releasing a process-local safety lock is best effort during shutdown.
        }
      };
    } catch (error) {
      if (!existsSync(lockPath)) {
        throw error;
      }
      const lockValue = readJson(lockPath);
      const ownerPid =
        isRecord(lockValue) && typeof lockValue.owner_pid === "number" ? lockValue.owner_pid : null;
      if (ownerPid !== null && isProcessAlive(ownerPid)) {
        throw new Error("Codex task session already has an active turn owner.", { cause: error });
      }
      unlinkSync(lockPath);
    }
  }
  throw new Error("Codex task session lock could not be acquired.");
}
