import { useUiText } from "@tutti/ui";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { UserActionError, readableActionError as readableError } from "../action-errors.js";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  useMutation,
  useQueryClient,
  type QueryClient as TanStackQueryClient,
} from "@tanstack/react-query";
import {
  ID_PREFIXES,
  isPrefixedId,
  relayProjectRouteSegment,
  type RelayProjectRef,
} from "@tutti/shared/ids";
import {
  maxStagedUploadBytesForPurpose,
  type RelayUploadPurpose,
  type Sha256Digest,
  type StagedUploadReference,
} from "@tutti/shared/schemas/api";
import {
  completeAccountProfile,
  startEmailLogin,
  verifyEmailLoginOrRestoreSession,
  workspacePath,
  type EmailLoginChallengeProjection,
  type ActiveClarificationProjection,
  type ExecutionActivitySummary,
  type ExecutionStatusProjection,
  type HostProjectApiClient,
  type MessageWindow,
  type QueryInvalidationHint,
  type ReadStateSummaryProjection,
  type ReadStateScope,
  type RelayInvalidationHint,
  type ScratchpadProjection,
  type TuttiApiClientOptions,
  type ViewerFileContentProjection,
  type WorklistProjection,
  createRelayApiClientFromRelay,
} from "@tutti/api-client";

import { parseAppRoute, type AppRoute } from "../routing.js";
import { useNotify } from "../notifications.js";
import { flattenWorklist, type SidebarStatusShortcutView } from "../ui/mappers/index.js";
import type { LoginFormState } from "../ui/pages/index.js";
import type { WorkspaceUnreadView } from "../ui/workspace-chrome.js";
import type { MessageHistoryEntry } from "./workspace-message-history.js";

const DEFAULT_DEV_RELAY_BASE_URL = "http://127.0.0.1:4370";

function defaultRelayBaseUrl(): string {
  if (import.meta.env.DEV) {
    return DEFAULT_DEV_RELAY_BASE_URL;
  }

  if (typeof window !== "undefined") {
    return window.location.origin;
  }

  return DEFAULT_DEV_RELAY_BASE_URL;
}

function resolveRelayBaseUrl(): string {
  const configured: unknown = import.meta.env.VITE_TUTTI_RELAY_URL;
  if (typeof configured === "string" && configured.trim() !== "") {
    return configured;
  }

  return defaultRelayBaseUrl();
}

export const relayBaseUrl = resolveRelayBaseUrl();
export const apiOptions: TuttiApiClientOptions = { relayBaseUrl };
export const HOST_PROJECTION_STALE_TIME_MS = 30_000;

export const queryKeys = {
  relayRoot: ["relay"] as const,
  me: ["relay", "me"] as const,
  recentProjects: ["relay", "projects", "recent"] as const,
  accountProjects: ["relay", "account-projects"] as const,
  projectAccess: (project: RelayProjectRef) => ["relay", "projects", project, "access"] as const,
  projectPresence: (relayProjectRef: RelayProjectRef) =>
    ["relay", "projects", relayProjectRef, "presence"] as const,
  relayJoinRoot: ["relay", "join"] as const,
  join: (joinToken: string) => ["relay", "join", joinToken] as const,
  bootstrap: (relayProjectRef: RelayProjectRef) => ["host", relayProjectRef, "bootstrap"] as const,
  hostRoot: (relayProjectRef: RelayProjectRef) => ["host", relayProjectRef] as const,
  hostSession: (relayProjectRef: RelayProjectRef) => ["host", relayProjectRef, "session"] as const,
  hostWorkspace: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "workspace"] as const,
  messages: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "messages", "main_chat"] as const,
  messagesWindow: (relayProjectRef: RelayProjectRef, limit: number) =>
    [...queryKeys.messages(relayProjectRef), { limit }] as const,
  messagesAround: (relayProjectRef: RelayProjectRef, messageId: string, limit: number) =>
    [...queryKeys.messages(relayProjectRef), { around: messageId, limit }] as const,
  messageHistory: (relayProjectRef: RelayProjectRef, entry: MessageHistoryEntry, limit: number) =>
    [...queryKeys.messages(relayProjectRef), { history: entry, limit }] as const,
  scratchpad: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "scratchpad"] as const,
  worklist: (relayProjectRef: RelayProjectRef) => ["host", relayProjectRef, "worklist"] as const,
  readState: (relayProjectRef: RelayProjectRef) => ["host", relayProjectRef, "read-state"] as const,
  activeClarification: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "clarification", "active"] as const,
  activeApproval: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "approval", "active"] as const,
  noActiveClarificationRoundMessages: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "clarification-round-messages", "none"] as const,
  clarificationRoundMessages: (relayProjectRef: RelayProjectRef, roundId: string) =>
    ["host", relayProjectRef, "clarification-round-messages", roundId] as const,
  task: (relayProjectRef: RelayProjectRef, taskId: string) =>
    ["host", relayProjectRef, "task", taskId] as const,
  taskDetail: (relayProjectRef: RelayProjectRef, taskId: string) =>
    ["host", relayProjectRef, "task-detail", taskId] as const,
  taskRunResults: (relayProjectRef: RelayProjectRef, taskId: string) =>
    ["host", relayProjectRef, "task-run-results", taskId] as const,
  executionStatus: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "execution-status"] as const,
  providerConfig: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "provider-config"] as const,
  providerUsage: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "provider-usage"] as const,
  projectTimeline: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "project-timeline"] as const,
  viewerRoot: (relayProjectRef: RelayProjectRef) => ["host", relayProjectRef, "viewer"] as const,
  viewerFile: (relayProjectRef: RelayProjectRef, path: string) =>
    ["host", relayProjectRef, "viewer", "file", path] as const,
  referenceFiles: (relayProjectRef: RelayProjectRef) =>
    ["host", relayProjectRef, "references", "files"] as const,
  artifacts: (relayProjectRef: RelayProjectRef) => ["host", relayProjectRef, "artifacts"] as const,
  artifactPreviewSession: (relayProjectRef: RelayProjectRef, previewMarker: string) =>
    ["relay", relayProjectRef, "artifact-preview-session", previewMarker] as const,
  skills: (relayProjectRef: RelayProjectRef) => ["host", relayProjectRef, "skills"] as const,
  skillDetail: (relayProjectRef: RelayProjectRef, skillName: string) =>
    ["host", relayProjectRef, "skills", skillName] as const,
};

export type ProcedureActionTracker =
  | { kind: "request" }
  | { kind: "unconfirmed"; commandId: string }
  | { kind: "activity"; activityRef: string; workflowRef?: string }
  | null;

export type ReferenceFileSortMode = "time" | "type";

export function currentPath(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export function navigate(path: string, options: { replace?: boolean } = {}): void {
  if (options.replace === true) {
    window.history.replaceState(null, "", path);
  } else {
    window.history.pushState(null, "", path);
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function navigateToOpenUrl(openUrl: string): void {
  const url = new URL(openUrl, window.location.origin);
  navigate(`${url.pathname}${url.search}${url.hash}`);
}

export function useAppRoute(): AppRoute {
  const [path, setPath] = useState(currentPath);

  useEffect(() => {
    const update = () => {
      setPath(currentPath());
    };

    window.addEventListener("popstate", update);
    // A child entry redirect can run before this parent effect subscribes.
    // Re-read once after subscribing so the URL and rendered route cannot diverge.
    update();
    return () => {
      window.removeEventListener("popstate", update);
    };
  }, []);

  return useMemo(() => {
    const url = new URL(path, window.location.origin);
    return parseAppRoute(url.pathname, url.search);
  }, [path]);
}

export { readableActionError as readableError } from "../action-errors.js";

export function invalidateEntryQueries(client: ReturnType<typeof useQueryClient>): void {
  void client.invalidateQueries({ queryKey: queryKeys.me });
  void client.invalidateQueries({ queryKey: queryKeys.recentProjects });
  void client.invalidateQueries({ queryKey: queryKeys.accountProjects });
}

export function invalidateRelayQueries(
  client: TanStackQueryClient,
  invalidates: RelayInvalidationHint[] | undefined,
): void {
  if (invalidates === undefined) {
    return;
  }

  for (const hint of invalidates) {
    switch (hint.kind) {
      case "all":
        void client.invalidateQueries({ queryKey: queryKeys.relayRoot });
        break;
      case "account_notifications":
        void client.invalidateQueries({ queryKey: ["relay", "account-notifications"] });
        break;
      case "me":
        void client.invalidateQueries({ queryKey: ["relay", "account-profile"] });
        void client.invalidateQueries({ queryKey: ["relay", "account-invitations"] });
        void client.invalidateQueries({ queryKey: queryKeys.me });
        break;
      case "recent_projects":
        void client.invalidateQueries({ queryKey: ["relay", "projects"] });
        void client.invalidateQueries({
          queryKey: ["host"],
          predicate: (query) => query.queryKey[2] === "bootstrap",
        });
        void client.invalidateQueries({ queryKey: queryKeys.recentProjects });
        void client.invalidateQueries({ queryKey: queryKeys.accountProjects });
        break;
      case "join_entries":
        void client.invalidateQueries({ queryKey: queryKeys.relayJoinRoot });
        break;
      case "project_presence":
        if (isPrefixedId(hint.relay_project_ref, ID_PREFIXES.relayProject)) {
          void client.invalidateQueries({
            queryKey: queryKeys.projectAccess(hint.relay_project_ref),
          });
          void client.invalidateQueries({
            queryKey: queryKeys.projectPresence(hint.relay_project_ref),
          });
        }
        break;
    }
  }
}

const sharedRelayStreams = new WeakMap<TanStackQueryClient, { users: number; close: () => void }>();
export function useRelayEvents(enabled: boolean): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let shared = sharedRelayStreams.get(client);
    if (!shared) {
      try {
        const connection = createRelayApiClientFromRelay(apiOptions).connectEvents({
          onReady: (event) => {
            if (event.payload.replay.status === "missed")
              void client.invalidateQueries({ queryKey: queryKeys.relayRoot });
          },
          onInvalidate: (invalidates) => invalidateRelayQueries(client, invalidates),
        });
        shared = { users: 0, close: () => connection.close() };
        sharedRelayStreams.set(client, shared);
      } catch {
        return;
      }
    }
    shared.users++;
    return () => {
      if (--shared.users === 0) {
        shared.close();
        sharedRelayStreams.delete(client);
      }
    };
  }, [enabled, client]);
}

export function invalidateHostQueries(
  client: TanStackQueryClient,
  relayProjectRef: RelayProjectRef,
  invalidates: QueryInvalidationHint[] | undefined,
): void {
  if (invalidates === undefined) {
    return;
  }

  for (const hint of invalidates) {
    switch (hint.kind) {
      case "all":
        void client.invalidateQueries({ queryKey: queryKeys.hostRoot(relayProjectRef) });
        break;
      case "workspace":
        void client.invalidateQueries({ queryKey: queryKeys.hostWorkspace(relayProjectRef) });
        void client.invalidateQueries({ queryKey: queryKeys.projectTimeline(relayProjectRef) });
        break;
      case "session":
        void client.invalidateQueries({ queryKey: queryKeys.hostSession(relayProjectRef) });
        break;
      case "bootstrap":
        void client.invalidateQueries({ queryKey: queryKeys.bootstrap(relayProjectRef) });
        break;
      case "messages":
        if (hint.scope === "main_chat") {
          void client.invalidateQueries({ queryKey: queryKeys.messages(relayProjectRef) });
        } else {
          void client.invalidateQueries({
            queryKey: queryKeys.clarificationRoundMessages(relayProjectRef, hint.round_id),
          });
        }
        break;
      case "scratchpad":
        void client.invalidateQueries({ queryKey: queryKeys.scratchpad(relayProjectRef) });
        break;
      case "worklist":
        void client.invalidateQueries({ queryKey: queryKeys.worklist(relayProjectRef) });
        break;
      case "read_state":
        void client.invalidateQueries({ queryKey: queryKeys.readState(relayProjectRef) });
        break;
      case "task":
        void client.invalidateQueries({ queryKey: queryKeys.task(relayProjectRef, hint.task_id) });
        break;
      case "task_detail":
        void client.invalidateQueries({
          queryKey: queryKeys.taskDetail(relayProjectRef, hint.task_id),
        });
        break;
      case "task_run_results":
        void client.invalidateQueries({
          queryKey: queryKeys.taskRunResults(relayProjectRef, hint.task_id),
        });
        void client.invalidateQueries({ queryKey: queryKeys.projectTimeline(relayProjectRef) });
        break;
      case "execution_status":
        void client.invalidateQueries({ queryKey: queryKeys.executionStatus(relayProjectRef) });
        break;
      case "approval":
        void client.invalidateQueries({ queryKey: queryKeys.activeApproval(relayProjectRef) });
        break;
      case "provider_config":
        void client.invalidateQueries({ queryKey: queryKeys.providerConfig(relayProjectRef) });
        break;
      case "provider_usage":
        void client.invalidateQueries({ queryKey: queryKeys.providerUsage(relayProjectRef) });
        void client.invalidateQueries({ queryKey: queryKeys.projectTimeline(relayProjectRef) });
        break;
      case "project_timeline":
        void client.invalidateQueries({ queryKey: queryKeys.projectTimeline(relayProjectRef) });
        break;
      case "viewer":
        void client.invalidateQueries({ queryKey: queryKeys.viewerRoot(relayProjectRef) });
        void client.invalidateQueries({ queryKey: queryKeys.projectTimeline(relayProjectRef) });
        if (hint.path === undefined || hint.path.startsWith("docs/reference")) {
          void client.invalidateQueries({ queryKey: queryKeys.referenceFiles(relayProjectRef) });
        }
        if (hint.path !== undefined) {
          void client.invalidateQueries({
            queryKey: queryKeys.viewerFile(relayProjectRef, hint.path),
          });
        }
        break;
      case "skills":
        void client.invalidateQueries({ queryKey: queryKeys.skills(relayProjectRef) });
        break;
      case "artifacts":
        void client.invalidateQueries({ queryKey: ["host", relayProjectRef, "completed-result"] });
        void client.invalidateQueries({ queryKey: queryKeys.artifacts(relayProjectRef) });
        break;
      case "recovery_summaries":
        void client.invalidateQueries({ queryKey: queryKeys.projectTimeline(relayProjectRef) });
        break;
      case "activity":
        break;
      case "clarification":
        void client.invalidateQueries({
          queryKey: queryKeys.activeClarification(relayProjectRef),
        });
        void client.invalidateQueries({ queryKey: queryKeys.projectTimeline(relayProjectRef) });
        if (hint.round_id !== undefined) {
          void client.invalidateQueries({
            queryKey: queryKeys.clarificationRoundMessages(relayProjectRef, hint.round_id),
          });
        }
        break;
    }
  }
}

export function emptyMessageWindow(): MessageWindow {
  return {
    items: [],
    window: {
      has_older: false,
      has_newer: false,
      limit: 100,
    },
  };
}

export function emptyWorklist(): WorklistProjection {
  return { modules: [] };
}

export function emptyScratchpad(): ScratchpadProjection {
  return {
    id: "current",
    state: "empty",
    topic: "",
    background_summary: "",
    current_consensus: [],
    open_questions: [],
    task_changes: [],
    receipts: [],
  };
}

export function unreadFromReadState(
  readState: ReadStateSummaryProjection | undefined,
): WorkspaceUnreadView {
  return {
    chat: readState?.scopes.chat.has_unread === true,
    worklist: readState?.scopes.worklist.has_unread === true,
    references: readState?.scopes.references.has_unread === true,
    skills: readState?.scopes.skills.has_unread === true,
  };
}

export function useMarkReadOnView({
  enabled,
  hostClient,
  relayProjectRef,
  readState,
  scope,
}: {
  enabled: boolean;
  hostClient: HostProjectApiClient;
  relayProjectRef: RelayProjectRef;
  readState: ReadStateSummaryProjection | undefined;
  scope: ReadStateScope;
}): void {
  const queryClientRef = useQueryClient();
  const submittedKeyRef = useRef<string | null>(null);
  const mutation = useMutation({
    mutationFn: (upToEventCursor: number) =>
      hostClient.markRead({ scope, up_to_event_cursor: upToEventCursor }),
    onSuccess: (response) => {
      invalidateHostQueries(queryClientRef, relayProjectRef, response.invalidates);
    },
    onError: () => {
      submittedKeyRef.current = null;
    },
  });

  useEffect(() => {
    if (!enabled || readState === undefined) {
      return;
    }

    const scopeState = readState.scopes[scope];
    if (!scopeState.has_unread) {
      if (scopeState.read_event_cursor >= scopeState.latest_event_cursor) {
        submittedKeyRef.current = null;
      }
      return;
    }

    const submissionKey = `${scope}:${scopeState.latest_event_cursor}`;
    if (submittedKeyRef.current === submissionKey || mutation.isPending) {
      return;
    }

    submittedKeyRef.current = submissionKey;
    mutation.mutate(scopeState.latest_event_cursor);
  }, [enabled, mutation, readState, scope]);
}

export function emptyActiveClarification(): ActiveClarificationProjection {
  return { state: "none" };
}

export function fallbackExecutionStatus(
  generatedAt: string,
  t: UiTranslator = englishText,
): ExecutionStatusProjection {
  return {
    status: "idle",
    summary: t("Idle"),
    updated_at: generatedAt,
  };
}

export function executionActivities(
  executionStatus: ExecutionStatusProjection,
): ExecutionActivitySummary[] {
  return (
    executionStatus.active_activities ??
    (executionStatus.active_activity === undefined ? [] : [executionStatus.active_activity])
  );
}

export function primaryExecutionActivity(
  executionStatus: ExecutionStatusProjection,
): ExecutionActivitySummary | undefined {
  return executionStatus.active_activity;
}

export function hasActiveWorkflow(
  executionStatus: ExecutionStatusProjection,
  workflowKind: NonNullable<ExecutionActivitySummary["workflow_kind"]>,
  lane?: ExecutionActivitySummary["lane"],
): boolean {
  return executionActivities(executionStatus).some((activity) => {
    if (activity.workflow_kind !== workflowKind) {
      return false;
    }

    return lane === undefined || (activity.lane ?? "foreground") === lane;
  });
}

export function hasBlockingForegroundActivity(executionStatus: ExecutionStatusProjection): boolean {
  if (
    executionStatus.blocked_by?.kind === "clarification" ||
    executionStatus.blocked_by?.kind === "approval"
  ) {
    return true;
  }

  return executionActivities(executionStatus).some((activity) => {
    if (activity.activity_kind === "run") {
      return true;
    }

    return (activity.lane ?? "foreground") === "foreground";
  });
}

export function referencesPath(relayProjectRef: RelayProjectRef, path?: string): string {
  const base = `/projects/${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}/references`;
  if (path === undefined) {
    return base;
  }

  return `${base}?path=${encodeURIComponent(path)}`;
}

export function artifactsPath(relayProjectRef: RelayProjectRef): string {
  return `/projects/${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}/artifacts`;
}

export function worklistPath(relayProjectRef: RelayProjectRef, taskId?: string): string {
  const base = `/projects/${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}/worklist`;
  if (taskId === undefined) {
    return base;
  }

  return `${base}?task=${encodeURIComponent(taskId)}`;
}

export function workspaceChatMessagePath(
  relayProjectRef: RelayProjectRef,
  messageId: string,
): string {
  return `${workspacePath(relayProjectRef)}?message=${encodeURIComponent(messageId)}`;
}

export function settingsPath(relayProjectRef: RelayProjectRef): string {
  return `/projects/${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}/settings`;
}

export function timelinePath(relayProjectRef: RelayProjectRef): string {
  return `/projects/${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}/timeline`;
}

export function skillsPath(relayProjectRef: RelayProjectRef, skillName?: string): string {
  const base = `/projects/${encodeURIComponent(relayProjectRouteSegment(relayProjectRef))}/skills`;
  if (skillName === undefined) {
    return base;
  }

  return `${base}?skill=${encodeURIComponent(skillName)}`;
}

export function statusShortcutTargetPath(
  relayProjectRef: RelayProjectRef,
  shortcut: SidebarStatusShortcutView,
): string {
  switch (shortcut.target.kind) {
    case "approval":
    case "clarification":
    case "scratchpad":
      return workspacePath(relayProjectRef);
    case "worklist":
      return worklistPath(relayProjectRef);
    case "references":
      return referencesPath(relayProjectRef);
    case "task":
      return worklistPath(relayProjectRef, shortcut.target.taskId);
  }
}

export function navigateToStatusShortcutTarget(
  relayProjectRef: RelayProjectRef,
  shortcut: SidebarStatusShortcutView,
): void {
  navigate(statusShortcutTargetPath(relayProjectRef, shortcut));
}

export function preferredWorklistTaskId(
  worklist: WorklistProjection,
  requestedTaskId: string | undefined,
): string | undefined {
  const tasks = flattenWorklist(worklist);
  if (requestedTaskId !== undefined && tasks.some((task) => task.id === requestedTaskId)) {
    return requestedTaskId;
  }

  const priority = ["running", "pending", "failed", "todo", "done"] as const;
  for (const status of priority) {
    const task = tasks.find((item) => item.status === status);
    if (task !== undefined) {
      return task.id;
    }
  }

  return undefined;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function blockedReasonLabel(
  reason: string | undefined,
  t: UiTranslator = englishText,
): string {
  switch (reason) {
    case "binary":
      return t("Binary file");
    case "too_large":
      return t("File too large");
    case "unsupported_encoding":
      return t("Unsupported encoding");
    case "restricted_path":
    case "secret_like":
      return t("Restricted file");
    default:
      return t("Preview unavailable");
  }
}

export function contentUnavailableLabel(
  content: ViewerFileContentProjection | undefined,
  t: UiTranslator = englishText,
): string | undefined {
  if (content === undefined || content.kind === "text") {
    return undefined;
  }

  return blockedReasonLabel(content.reason, t);
}

function hexFromBuffer(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256File(file: File): Promise<Sha256Digest> {
  if (globalThis.crypto?.subtle === undefined) {
    throw new UserActionError("upload_hash_unavailable");
  }

  return `sha256:${hexFromBuffer(await globalThis.crypto.subtle.digest("SHA-256", await file.arrayBuffer()))}`;
}

export async function stageUploadFile(options: {
  relayProjectRef: RelayProjectRef;
  purpose: RelayUploadPurpose;
  file: File;
}): Promise<StagedUploadReference> {
  if (options.file.size <= 0) {
    throw new UserActionError("upload_empty");
  }
  const maxBytes = maxStagedUploadBytesForPurpose(options.purpose);
  if (options.file.size > maxBytes) {
    throw new UserActionError("upload_too_large");
  }

  const sha256 = await sha256File(options.file);
  const mediaType = options.file.type === "" ? undefined : options.file.type;
  const relayClient = createRelayApiClientFromRelay(apiOptions);
  const uploadPayload =
    options.purpose === "skill_zip"
      ? {
          relay_project_ref: options.relayProjectRef,
          purpose: "skill_zip" as const,
          file_name: options.file.name,
          size_bytes: options.file.size,
          sha256,
          ...(mediaType === undefined ? {} : { media_type: mediaType }),
        }
      : {
          relay_project_ref: options.relayProjectRef,
          purpose: "reference_file" as const,
          file_name: options.file.name,
          size_bytes: options.file.size,
          sha256,
          ...(mediaType === undefined ? {} : { media_type: mediaType }),
        };
  const response = await relayClient.startUpload(uploadPayload);
  if (response.result === undefined) {
    throw new UserActionError("upload_storage_unavailable");
  }

  const headers = new Headers(response.result.put.headers ?? {});
  if (mediaType !== undefined && !headers.has("content-type")) {
    headers.set("content-type", mediaType);
  }
  let putResponse: Response;
  try {
    putResponse = await fetch(response.result.put.url, {
      method: response.result.put.method,
      headers,
      body: options.file,
    });
  } catch {
    throw new UserActionError("upload_storage_unavailable");
  }
  if (!putResponse.ok) {
    throw new UserActionError("upload_storage_unavailable");
  }

  return {
    upload_id: response.result.upload.upload_id,
    file_name: response.result.upload.file_name,
    size_bytes: response.result.upload.size_bytes,
    sha256: response.result.upload.sha256,
    ...(response.result.upload.media_type === undefined
      ? {}
      : { media_type: response.result.upload.media_type }),
  };
}

export function useLoginController(onLoggedIn?: () => void) {
  const t = useUiText();

  const queryClientRef = useQueryClient();
  const notifications = useNotify();
  const [phase, setPhase] = useState<"identity" | "code" | "profile">("identity");
  const [challenge, setChallenge] = useState<EmailLoginChallengeProjection | null>(null);
  const [form, setForm] = useState<LoginFormState>({
    email: "",
    displayName: "",
    code: "",
  });
  const startMutation = useMutation({
    mutationFn: async () => {
      const email = form.email.trim();
      const response = await startEmailLogin(apiOptions, {
        email,
      });
      if (response.result === undefined) {
        throw new Error("Login challenge was not returned");
      }

      return {
        challenge: response.result.challenge,
        disposition: response.disposition,
        email,
      };
    },
    onSuccess: ({ challenge: nextChallenge, disposition, email }) => {
      setChallenge(nextChallenge);
      setForm((current) => ({ ...current, code: "" }));
      setPhase("code");
      notifications.notify({
        tone: "success",
        title:
          disposition.kind === "otp_already_pending"
            ? t("Verification email already sent")
            : t("Verification email sent"),
        titleCopy:
          disposition.kind === "otp_already_pending"
            ? { source: "Verification email already sent" }
            : { source: "Verification email sent" },
        message:
          disposition.kind === "otp_already_pending"
            ? t("Verification email already sent to {0}.", { "0": email })
            : t("Verification email sent to {0}.", { "0": email }),
        messageCopy:
          disposition.kind === "otp_already_pending"
            ? { source: "Verification email already sent to {0}.", values: { "0": email } }
            : { source: "Verification email sent to {0}.", values: { "0": email } },
      });
    },
  });
  const verifyMutation = useMutation({
    mutationFn: async () => {
      if (challenge === null) {
        throw new Error("Login challenge is missing");
      }

      return verifyEmailLoginOrRestoreSession(
        apiOptions,
        {
          challenge_ref: challenge.challenge_ref,
          code: form.code.trim(),
        },
        form.email,
      );
    },
    onSuccess: (result) => {
      if (!result.account.profile_complete) {
        void queryClientRef.invalidateQueries({ queryKey: queryKeys.me });
        setForm((current) => ({ ...current, displayName: "" }));
        setPhase("profile");
        return;
      }

      invalidateEntryQueries(queryClientRef);
      onLoggedIn?.();
    },
  });
  const profileMutation = useMutation({
    mutationFn: async () => {
      const response = await completeAccountProfile(apiOptions, {
        display_name: form.displayName.trim(),
      });
      if (response.result === undefined) {
        throw new Error("Profile response was not returned");
      }

      return response.result.account;
    },
    onSuccess: () => {
      invalidateEntryQueries(queryClientRef);
      onLoggedIn?.();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phase === "identity" && form.email.trim() !== "") {
      startMutation.mutate();
      return;
    }

    if (phase === "code" && challenge !== null && form.code.trim() !== "") {
      verifyMutation.mutate();
      return;
    }

    if (phase === "profile" && form.displayName.trim() !== "") {
      profileMutation.mutate();
    }
  };
  const pending = startMutation.isPending || verifyMutation.isPending || profileMutation.isPending;
  const error =
    phase === "identity"
      ? startMutation.error
      : phase === "code"
        ? (verifyMutation.error ?? startMutation.error)
        : profileMutation.error;

  return {
    phase,
    form,
    pending,
    submitDisabled:
      phase === "identity"
        ? form.email.trim() === ""
        : phase === "code"
          ? challenge === null || form.code.replace(/\s+/gu, "").length !== 6
          : form.displayName.trim() === "",
    challengeEmailHint: challenge?.email_hint ?? null,
    error: error === null ? null : readableError(error, "login"),
    onChange: (patch: Partial<LoginFormState>) => {
      setForm((current) => ({
        ...current,
        ...patch,
        ...(patch.code === undefined ? {} : { code: patch.code.replace(/\D/gu, "").slice(0, 6) }),
      }));
    },
    onSubmit: submit,
    onBack: () => {
      startMutation.reset();
      verifyMutation.reset();
      profileMutation.reset();
      setChallenge(null);
      setForm((current) => ({ ...current, code: "" }));
      setPhase("identity");
    },
  };
}

export function useProfileCompletionController(onCompleted?: () => void) {
  const queryClientRef = useQueryClient();
  const [form, setForm] = useState<LoginFormState>({
    email: "",
    displayName: "",
    code: "",
  });
  const profileMutation = useMutation({
    mutationFn: async () => {
      const response = await completeAccountProfile(apiOptions, {
        display_name: form.displayName.trim(),
      });
      if (response.result === undefined) {
        throw new Error("Profile response was not returned");
      }

      return response.result.account;
    },
    onSuccess: () => {
      invalidateEntryQueries(queryClientRef);
      onCompleted?.();
    },
  });

  return {
    phase: "profile" as const,
    form,
    pending: profileMutation.isPending,
    submitDisabled: form.displayName.trim() === "",
    challengeEmailHint: null,
    error: profileMutation.error === null ? null : readableError(profileMutation.error),
    onChange: (patch: Partial<LoginFormState>) => {
      setForm((current) => ({
        ...current,
        ...patch,
        ...(patch.code === undefined ? {} : { code: patch.code.replace(/\D/gu, "").slice(0, 6) }),
      }));
    },
    onSubmit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (form.displayName.trim() !== "") {
        profileMutation.mutate();
      }
    },
  };
}
