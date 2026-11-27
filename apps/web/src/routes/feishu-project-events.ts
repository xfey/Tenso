import type { QueryClient } from "@tanstack/react-query";

import type { QueryInvalidationHint } from "@tutti/api-client";
import type { RelayProjectRef, TaskId } from "@tutti/shared/ids";

export const feishuProjectQueryKeys = {
  root: (relayProjectRef: RelayProjectRef) => ["feishu-project", relayProjectRef] as const,
  supporting: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "supporting"] as const,
  skills: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "supporting", "skills"] as const,
  skillDetails: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "supporting", "skill"] as const,
  skillDetail: (relayProjectRef: RelayProjectRef, name: string) =>
    ["feishu-project", relayProjectRef, "supporting", "skill", name] as const,
  timeline: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "supporting", "timeline"] as const,
  bootstrap: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "bootstrap"] as const,
  scratchpad: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "scratchpad"] as const,
  worklist: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "worklist"] as const,
  executionStatus: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "execution-status"] as const,
  artifacts: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "artifacts"] as const,
  artifactPreviewSession: (relayProjectRef: RelayProjectRef, previewMarker: string) =>
    ["feishu-project", relayProjectRef, "artifact-preview-session", previewMarker] as const,
  activeClarification: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "active-clarification"] as const,
  clarificationMessages: (relayProjectRef: RelayProjectRef, roundId: string) =>
    ["feishu-project", relayProjectRef, "clarification-messages", roundId] as const,
  activeApproval: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "active-approval"] as const,
  referenceFiles: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "reference-files"] as const,
  viewerFiles: (relayProjectRef: RelayProjectRef) =>
    ["feishu-project", relayProjectRef, "viewer-file"] as const,
  viewerFile: (relayProjectRef: RelayProjectRef, path: string) =>
    ["feishu-project", relayProjectRef, "viewer-file", path] as const,
  taskDetail: (relayProjectRef: RelayProjectRef, taskId: TaskId | "none") =>
    ["feishu-project", relayProjectRef, "task-detail", taskId] as const,
  taskRunResults: (relayProjectRef: RelayProjectRef, taskId: TaskId | "none") =>
    ["feishu-project", relayProjectRef, "task-run-results", taskId] as const,
};

export function invalidateFeishuProjectRoot(
  queryClient: QueryClient,
  relayProjectRef: RelayProjectRef,
): void {
  void queryClient.invalidateQueries({
    queryKey: feishuProjectQueryKeys.root(relayProjectRef),
  });
}

export function invalidateFeishuProjectQueries(
  queryClient: QueryClient,
  relayProjectRef: RelayProjectRef,
  invalidates: QueryInvalidationHint[] | undefined,
): void {
  if (invalidates === undefined) {
    return;
  }
  if (
    invalidates.some((hint) =>
      ["artifacts", "task_run_results", "task_detail", "worklist"].includes(hint.kind),
    )
  ) {
    void queryClient.invalidateQueries({
      queryKey: ["feishu-project", relayProjectRef, "completed-result"],
    });
  }
  if (invalidates.some((hint) => hint.kind === "all")) {
    invalidateFeishuProjectRoot(queryClient, relayProjectRef);
    return;
  }
  if (invalidates.some((hint) => ["workspace", "worklist", "execution_status"].includes(hint.kind)))
    void queryClient.invalidateQueries({
      queryKey: ["feishu-project", relayProjectRef, "connection"],
    });
  for (const hint of invalidates) {
    switch (hint.kind) {
      case "all":
        break;
      case "bootstrap":
      case "workspace":
      case "session":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.bootstrap(relayProjectRef),
        });
        break;
      case "scratchpad":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.scratchpad(relayProjectRef),
        });
        break;
      case "worklist":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.worklist(relayProjectRef),
        });
        break;
      case "task":
      case "task_detail":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.taskDetail(relayProjectRef, hint.task_id as TaskId),
        });
        break;
      case "task_run_results":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.taskRunResults(relayProjectRef, hint.task_id as TaskId),
        });
        break;
      case "messages":
        if (hint.scope === "clarification_round") {
          void queryClient.invalidateQueries({
            queryKey: feishuProjectQueryKeys.clarificationMessages(relayProjectRef, hint.round_id),
          });
        }
        break;
      case "clarification":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.activeClarification(relayProjectRef),
        });
        if (hint.round_id !== undefined) {
          void queryClient.invalidateQueries({
            queryKey: feishuProjectQueryKeys.clarificationMessages(relayProjectRef, hint.round_id),
          });
        }
        break;
      case "approval":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.activeApproval(relayProjectRef),
        });
        break;
      case "execution_status":
      case "activity":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.executionStatus(relayProjectRef),
        });
        break;
      case "viewer":
        if (hint.path === undefined || hint.path.startsWith("docs/reference")) {
          void queryClient.invalidateQueries({
            queryKey: feishuProjectQueryKeys.referenceFiles(relayProjectRef),
          });
          void queryClient.invalidateQueries({
            queryKey: feishuProjectQueryKeys.viewerFiles(relayProjectRef),
          });
        }
        break;
      case "artifacts":
        void queryClient.invalidateQueries({
          queryKey: feishuProjectQueryKeys.artifacts(relayProjectRef),
        });
        break;
      case "read_state":
      case "provider_config":
      case "provider_usage":
      case "project_timeline":
      case "skills":
      case "recovery_summaries":
        break;
    }
  }
  // Inactive queries become stale; only the mounted supporting page refetches.
  const supportingKeys = new Map<string, readonly string[]>();
  const add = (key: readonly string[]) => supportingKeys.set(JSON.stringify(key), key);
  for (const hint of invalidates) {
    if (hint.kind === "skills") {
      add(feishuProjectQueryKeys.skills(relayProjectRef));
      add(feishuProjectQueryKeys.skillDetails(relayProjectRef));
    }
    if (
      [
        "workspace",
        "viewer",
        "worklist",
        "task",
        "task_detail",
        "task_run_results",
        "clarification",
        "project_timeline",
        "provider_usage",
      ].includes(hint.kind) ||
      (hint.kind === "messages" && hint.scope === "clarification_round")
    ) {
      add(feishuProjectQueryKeys.timeline(relayProjectRef));
    }
  }
  for (const queryKey of supportingKeys.values()) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

export function shouldRunFeishuFocusFallback(input: {
  streamStatus: "connecting" | "open" | "reconnecting" | "stale" | "closed" | undefined;
  nowMs: number;
  lastRefreshAtMs: number;
  throttleMs?: number;
}): boolean {
  return (
    input.streamStatus !== "open" &&
    input.nowMs - input.lastRefreshAtMs >= (input.throttleMs ?? 30_000)
  );
}
