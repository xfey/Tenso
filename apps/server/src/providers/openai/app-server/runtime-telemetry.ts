import { isAbsolute, relative, resolve } from "node:path";
import type { ActivityRef } from "@tutti/shared/ids";
import type { ExecutionRuntimeAction, ExecutionRuntimeSnapshot } from "@tutti/shared/schemas/api";
import { classifyViewerPath, redactAndTruncateText } from "@tutti/shared/utils";

import { extractCodexAppServerTokenUsage, type OpenAiTokenUsage } from "../token-usage.js";
import type {
  CodexAppServerJsonRpcNotification,
  CodexAppServerJsonRpcServerRequest,
} from "./json-rpc.js";

const DEFAULT_ACTION_MIN_VISIBLE_MS = 1_000;
const MAX_ACTION_DETAIL_LENGTH = 160;
const MAX_ACTION_PATH_LENGTH = 120;

export type CodexAppServerRuntimeTelemetryOptions = {
  activityRef: ActivityRef;
  stageId?: string;
  startedAt?: string;
  workspaceRoot?: string;
  actionMinVisibleMs?: number;
  now?: () => Date;
  onSnapshot?: (snapshot: ExecutionRuntimeSnapshot) => void;
};

type RuntimePatch = {
  tokenUsage?: OpenAiTokenUsage;
  currentAction?: RuntimeActionSignal;
};

type RuntimeActionSignal = {
  action: ExecutionRuntimeAction;
  detail?: string;
  completionDetail?: string;
};

type ActiveRuntimeItem = RuntimeActionSignal & {
  order: number;
};

export type CodexAppServerRuntimeObserver = {
  notification: (notification: CodexAppServerJsonRpcNotification) => void;
  serverRequest: (request: CodexAppServerJsonRpcServerRequest) => void;
  flush: () => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function itemFromNotification(
  notification: CodexAppServerJsonRpcNotification,
): Record<string, unknown> | undefined {
  if (!isRecord(notification.params) || !isRecord(notification.params.item)) {
    return undefined;
  }
  return notification.params.item;
}

function itemId(item: Record<string, unknown>): string | undefined {
  return typeof item.id === "string" && item.id !== "" ? item.id : undefined;
}

const CHECK_COMMAND_PATTERN =
  /(?:^|[\s;&|])(?:(?:npm|pnpm|yarn|bun)\s+(?:(?:run|exec|x)\s+)?(?:test|lint|check|typecheck|build)|(?:npx|pnpm\s+exec|yarn\s+exec|bunx)\s+(?:vitest|jest|eslint|tsc|biome|prettier)|pytest|vitest|jest|cargo\s+(?:test|check|clippy|build)|go\s+test|dotnet\s+(?:test|build)|gradle\w*\s+(?:test|check|build)|make\s+(?:test|check|lint|build)|tsc(?:\s|$)|eslint(?:\s|$)|biome\s+check|ruff\s+check|mypy(?:\s|$)|swift\s+test|xcodebuild(?:\s|$))/iu;

function boundedDetail(value: string): string | undefined {
  const detail = redactAndTruncateText(
    value.trim().replace(/\s+/gu, " "),
    MAX_ACTION_DETAIL_LENGTH,
  );
  return detail === "" ? undefined : detail;
}

function safeProjectPath(value: unknown, workspaceRoot: string | undefined): string | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }

  const rawPath = value.trim();
  let candidate = rawPath;
  if (isAbsolute(rawPath)) {
    if (workspaceRoot === undefined) {
      return undefined;
    }
    candidate = relative(resolve(workspaceRoot), resolve(rawPath));
  }

  const classification = classifyViewerPath(candidate);
  if (
    classification.kind === "rejected" ||
    classification.path_kind === "root" ||
    classification.normalized_path === ""
  ) {
    return undefined;
  }

  return redactAndTruncateText(classification.normalized_path, MAX_ACTION_PATH_LENGTH);
}

function firstSafePath(
  records: readonly Record<string, unknown>[],
  workspaceRoot: string | undefined,
  keys: readonly ("path" | "name")[] = ["path"],
): string | undefined {
  for (const record of records) {
    for (const key of keys) {
      const path = safeProjectPath(record[key], workspaceRoot);
      if (path !== undefined) {
        return path;
      }
    }
  }
  return undefined;
}

function safeToolName(item: Record<string, unknown>): string | undefined {
  for (const key of ["tool", "toolName", "name"] as const) {
    const value = item[key];
    if (typeof value === "string" && value.length <= 64 && /^[A-Za-z0-9@._:/-]+$/u.test(value)) {
      return value;
    }
  }
  return undefined;
}

function commandCheckDetail(commands: readonly string[]): {
  detail: string;
  completionDetail: string;
} {
  const command = commands.join(" ");
  const workspace = /--workspace(?:=|\s+)(@?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)/iu.exec(
    command,
  )?.[1];
  const target = workspace === undefined ? "the project" : workspace;

  if (/(?:^|[\s:./_-])(?:test|tests|pytest|vitest|jest)(?:$|[\s:./_-])/iu.test(command)) {
    return {
      detail: workspace === undefined ? "Running project tests" : `Running tests for ${target}`,
      completionDetail: "Interpreting test results",
    };
  }
  if (/(?:typecheck|\btsc\b|\bmypy\b)/iu.test(command)) {
    return {
      detail: `Checking types for ${target}`,
      completionDetail: "Evaluating type-check results",
    };
  }
  if (/(?:lint|eslint|biome|prettier|ruff|clippy)/iu.test(command)) {
    return {
      detail: `Checking code quality for ${target}`,
      completionDetail: "Evaluating code-quality results",
    };
  }
  if (/(?:^|[\s:./_-])build(?:$|[\s:./_-])|xcodebuild/iu.test(command)) {
    return {
      detail: workspace === undefined ? "Building the project" : `Building ${workspace}`,
      completionDetail: "Evaluating the build result",
    };
  }
  return {
    detail: "Running project checks",
    completionDetail: "Evaluating check results",
  };
}

function commandActionFromItem(
  item: Record<string, unknown>,
  workspaceRoot: string | undefined,
): RuntimeActionSignal {
  const commandActions = Array.isArray(item.commandActions)
    ? item.commandActions.filter(isRecord)
    : [];
  const commands = [item.command, ...commandActions.map((action) => action.command)].filter(
    (command): command is string => typeof command === "string",
  );
  if (commands.some((command) => CHECK_COMMAND_PATTERN.test(command))) {
    const check = commandCheckDetail(commands);
    return {
      action: "running_checks",
      detail: check.detail,
      completionDetail: check.completionDetail,
    };
  }

  const actionTypes = commandActions
    .map((action) => action.type)
    .filter((type): type is string => typeof type === "string");
  if (actionTypes.some((type) => type === "search" || type === "listFiles")) {
    const path = firstSafePath(commandActions, workspaceRoot, ["path", "name"]);
    return {
      action: "searching_codebase",
      ...(path === undefined ? {} : { detail: `Searching in ${path}` }),
      completionDetail: "Interpreting search results",
    };
  }
  if (actionTypes.includes("read")) {
    const path = firstSafePath(commandActions, workspaceRoot, ["path", "name"]);
    return {
      action: "reading_files",
      ...(path === undefined ? {} : { detail: `Reading ${path}` }),
      completionDetail:
        path === undefined ? "Understanding project context" : `Understanding ${path}`,
    };
  }
  return {
    action: "running_command",
    completionDetail: "Evaluating command output",
  };
}

function fileChangeSignal(
  item: Record<string, unknown>,
  workspaceRoot: string | undefined,
): RuntimeActionSignal {
  const changes = Array.isArray(item.changes) ? item.changes.filter(isRecord) : [];
  const path = firstSafePath([item, ...changes], workspaceRoot);
  return {
    action: "editing_files",
    ...(path === undefined ? {} : { detail: `Editing ${path}` }),
    completionDetail: "Reviewing changes",
  };
}

function actionFromItem(
  item: Record<string, unknown>,
  workspaceRoot: string | undefined,
): RuntimeActionSignal | undefined {
  switch (item.type) {
    case "reasoning":
    case "contextCompaction":
      return { action: "analyzing_task" };
    case "plan":
      return { action: "planning" };
    case "commandExecution":
      return commandActionFromItem(item, workspaceRoot);
    case "fileChange":
      return fileChangeSignal(item, workspaceRoot);
    case "imageView": {
      const path = firstSafePath([item], workspaceRoot);
      return {
        action: "reading_files",
        detail: path === undefined ? "Inspecting a project visual" : `Inspecting ${path}`,
        completionDetail: "Evaluating the project visual",
      };
    }
    case "webSearch":
      return {
        action: "using_tool",
        detail: "Searching the web",
        completionDetail: "Interpreting web search results",
      };
    case "collabAgentToolCall":
    case "subAgentActivity":
      return {
        action: "using_tool",
        detail: "Coordinating a sub-agent",
        completionDetail: "Evaluating the sub-agent result",
      };
    case "imageGeneration":
      return {
        action: "using_tool",
        detail: "Generating an image",
        completionDetail: "Evaluating the generated image",
      };
    case "mcpToolCall":
    case "dynamicToolCall": {
      const tool = safeToolName(item);
      return {
        action: "using_tool",
        ...(tool === undefined ? {} : { detail: `Using ${tool}` }),
        completionDetail: "Evaluating tool output",
      };
    }
    default:
      return undefined;
  }
}

function actionFromNotificationMethod(
  notification: CodexAppServerJsonRpcNotification,
  workspaceRoot: string | undefined,
): RuntimeActionSignal | undefined {
  const method = notification.method;

  if (method === "turn/started" || method.startsWith("item/reasoning/")) {
    return { action: "analyzing_task" };
  }
  if (method === "turn/plan/updated" || method.startsWith("item/plan/")) {
    return { action: "planning" };
  }
  if (method === "turn/diff/updated" || method.startsWith("item/fileChange/")) {
    const params = isRecord(notification.params) ? notification.params : {};
    const rawPaths: unknown = params.paths;
    const paths = Array.isArray(rawPaths)
      ? (rawPaths as unknown[]).map((path): Record<string, unknown> => ({ path }))
      : [];
    return fileChangeSignal({ ...params, changes: paths }, workspaceRoot);
  }
  if (method === "turn/completed") {
    return { action: "preparing_result" };
  }
  if (method.startsWith("item/mcpToolCall/")) {
    return { action: "using_tool", completionDetail: "Evaluating tool output" };
  }
  return undefined;
}

function requestKey(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") {
    return undefined;
  }
  return `${typeof value}:${String(value)}`;
}

function resolvedRequestKey(notification: CodexAppServerJsonRpcNotification): string | undefined {
  if (notification.method !== "serverRequest/resolved" || !isRecord(notification.params)) {
    return undefined;
  }
  return requestKey(notification.params.requestId);
}

function isWaitingRequest(request: CodexAppServerJsonRpcServerRequest): boolean {
  return (
    request.method.includes("requestApproval") ||
    request.method === "applyPatchApproval" ||
    request.method === "execCommandApproval" ||
    request.method === "item/tool/requestUserInput" ||
    request.method === "mcpServer/elicitation/request"
  );
}

function runtimeTokenUsage(usage: OpenAiTokenUsage) {
  return {
    input_tokens: usage.input_tokens,
    cached_input_tokens: usage.cached_input_tokens,
    output_tokens: usage.output_tokens,
    reasoning_output_tokens: usage.reasoning_output_tokens,
    total_tokens: usage.total_tokens,
  };
}

export function createCodexAppServerRuntimeObserver(
  options: CodexAppServerRuntimeTelemetryOptions,
): CodexAppServerRuntimeObserver {
  let latest: ExecutionRuntimeSnapshot | undefined;
  let timer: NodeJS.Timeout | undefined;
  let lastEmittedAt: number | undefined;
  let lastEmittedActionKey: string | undefined;
  let pendingSnapshot: ExecutionRuntimeSnapshot | undefined;
  let lastCompletedDetail: string | undefined;
  let itemOrder = 0;
  const activeItems = new Map<string, ActiveRuntimeItem>();
  const waitingRequests = new Set<string>();
  const actionMinVisibleMs = Math.max(
    0,
    options.actionMinVisibleMs ?? DEFAULT_ACTION_MIN_VISIBLE_MS,
  );
  const now = options.now ?? (() => new Date());

  const snapshotActionKey = (snapshot: ExecutionRuntimeSnapshot | undefined) =>
    snapshot?.current_action === undefined
      ? undefined
      : `${snapshot.current_action}\u0000${snapshot.current_action_detail ?? ""}`;

  const emit = (snapshot: ExecutionRuntimeSnapshot | undefined = latest) => {
    if (snapshot === undefined || options.onSnapshot === undefined) {
      return;
    }

    lastEmittedAt = Date.now();
    lastEmittedActionKey = snapshotActionKey(snapshot);
    observeRuntime(() => options.onSnapshot?.(snapshot));
  };

  const publishPendingSnapshot = () => {
    const snapshot = pendingSnapshot;
    pendingSnapshot = undefined;
    emit(snapshot);

    if (
      latest?.current_action !== undefined &&
      snapshotActionKey(latest) !== lastEmittedActionKey
    ) {
      pendingSnapshot = latest;
      schedulePendingSnapshot();
    }
  };

  const schedulePendingSnapshot = () => {
    if (options.onSnapshot === undefined || pendingSnapshot === undefined) {
      return;
    }

    if (lastEmittedAt === undefined) {
      publishPendingSnapshot();
      return;
    }

    const elapsed = Date.now() - lastEmittedAt;
    if (elapsed >= actionMinVisibleMs) {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      publishPendingSnapshot();
      return;
    }

    if (timer !== undefined) {
      return;
    }

    timer = setTimeout(
      () => {
        timer = undefined;
        publishPendingSnapshot();
      },
      Math.max(1, actionMinVisibleMs - elapsed),
    );
  };

  const scheduleActionEmit = (preservePendingAction: boolean) => {
    if (options.onSnapshot === undefined || latest?.current_action === undefined) {
      return;
    }

    if (pendingSnapshot !== undefined) {
      if (preservePendingAction) {
        return;
      }
      if (snapshotActionKey(latest) !== lastEmittedActionKey) {
        pendingSnapshot = latest;
      }
      return;
    }
    if (snapshotActionKey(latest) === lastEmittedActionKey) {
      return;
    }

    pendingSnapshot = latest;
    schedulePendingSnapshot();
  };

  const update = (
    patch: RuntimePatch,
    scheduleAction = patch.currentAction !== undefined,
    preservePendingAction = false,
  ) => {
    if (patch.currentAction === undefined && patch.tokenUsage === undefined) {
      return;
    }

    const updatedAt = now().toISOString();
    latest = {
      activity_ref: options.activityRef,
      ...(options.stageId === undefined ? {} : { stage_id: options.stageId }),
      ...(options.startedAt === undefined ? {} : { started_at: options.startedAt }),
      ...(latest?.token_usage === undefined ? {} : { token_usage: latest.token_usage }),
      ...(latest?.current_action === undefined ? {} : { current_action: latest.current_action }),
      ...(latest?.current_action_detail === undefined
        ? {}
        : { current_action_detail: latest.current_action_detail }),
      ...(latest?.current_action_started_at === undefined
        ? {}
        : { current_action_started_at: latest.current_action_started_at }),
      updated_at: updatedAt,
    };
    if (patch.tokenUsage !== undefined) {
      latest.token_usage = runtimeTokenUsage(patch.tokenUsage);
    }
    if (patch.currentAction !== undefined) {
      const previousActionKey = snapshotActionKey(latest);
      latest.current_action = patch.currentAction.action;
      const detail =
        patch.currentAction.detail === undefined
          ? undefined
          : boundedDetail(patch.currentAction.detail);
      if (detail === undefined) {
        delete latest.current_action_detail;
      } else {
        latest.current_action_detail = detail;
      }
      if (snapshotActionKey(latest) !== previousActionKey) {
        latest.current_action_started_at = updatedAt;
      }
    }

    if (!scheduleAction && pendingSnapshot !== undefined) {
      pendingSnapshot = latest;
    }

    if (scheduleAction) {
      scheduleActionEmit(preservePendingAction);
    }
  };

  const currentItemAction = (): RuntimeActionSignal | undefined => {
    let current: ActiveRuntimeItem | undefined;
    for (const item of activeItems.values()) {
      if (current === undefined || item.order > current.order) {
        current = item;
      }
    }
    return current;
  };

  const fallbackAction = (): RuntimeActionSignal => ({
    action: "analyzing_task",
    ...(lastCompletedDetail === undefined ? {} : { detail: lastCompletedDetail }),
  });

  const resumeCurrentAction = () => {
    update(
      {
        currentAction:
          waitingRequests.size > 0
            ? { action: "waiting_for_approval" }
            : (currentItemAction() ?? fallbackAction()),
      },
      true,
      true,
    );
  };

  return {
    notification: (notification) => {
      const tokenUsage = extractCodexAppServerTokenUsage([notification]);
      if (tokenUsage !== undefined) {
        update({ tokenUsage }, false);
      }

      const request = resolvedRequestKey(notification);
      if (request !== undefined) {
        if (waitingRequests.delete(request)) {
          resumeCurrentAction();
        }
        return;
      }

      if (notification.method === "item/started") {
        const item = itemFromNotification(notification);
        const id = item === undefined ? undefined : itemId(item);
        let action = item === undefined ? undefined : actionFromItem(item, options.workspaceRoot);
        if (
          action?.action === "analyzing_task" &&
          action.detail === undefined &&
          lastCompletedDetail !== undefined
        ) {
          action = { ...action, detail: lastCompletedDetail };
        }
        if (id !== undefined && action !== undefined) {
          itemOrder += 1;
          activeItems.set(id, { ...action, order: itemOrder });
          if (waitingRequests.size === 0) {
            update({ currentAction: action });
          }
        }
        return;
      }

      if (notification.method === "item/completed") {
        const item = itemFromNotification(notification);
        const id = item === undefined ? undefined : itemId(item);
        const completed = id === undefined ? undefined : activeItems.get(id);
        if (id !== undefined && activeItems.delete(id)) {
          if (completed?.completionDetail !== undefined) {
            lastCompletedDetail = completed.completionDetail;
          }
          resumeCurrentAction();
        }
        return;
      }

      let currentAction = actionFromNotificationMethod(notification, options.workspaceRoot);
      const activeAction = currentItemAction();
      if (
        currentAction !== undefined &&
        currentAction.detail === undefined &&
        activeAction?.action === currentAction.action
      ) {
        currentAction = activeAction;
      }
      if (
        currentAction?.action === "analyzing_task" &&
        currentAction.detail === undefined &&
        lastCompletedDetail !== undefined
      ) {
        currentAction = { ...currentAction, detail: lastCompletedDetail };
      }
      if (currentAction !== undefined && waitingRequests.size === 0) {
        update({ currentAction });
      }
    },
    serverRequest: (request) => {
      if (!isWaitingRequest(request)) {
        return;
      }
      const key = requestKey(request.id);
      if (key !== undefined) {
        waitingRequests.add(key);
      }
      update({ currentAction: { action: "waiting_for_approval" } });
    },
    flush: () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pendingSnapshot = undefined;
      if (
        latest?.current_action !== undefined &&
        snapshotActionKey(latest) !== lastEmittedActionKey
      ) {
        emit();
      }
    },
  };
}
import { observeRuntime } from "../../../runtime-observation.js";
