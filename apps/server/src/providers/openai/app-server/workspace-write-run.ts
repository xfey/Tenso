import { startCodexAppServerProcess } from "./start-process.js";
import { prepareModelSourceInput } from "./source-input.js";
import { parseStructuredJson, StructuredJsonError } from "../structured-json.js";
import {
  officialConnectorOverrides,
  assertOfficialConnectorConfiguration,
} from "../../../connectors/index.js";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { ActivityRef, TaskId } from "@tutti/shared/ids";

import { discoverCodexAppServerSkills } from "./skill-discovery.js";
import {
  DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS,
  managedInvocationBudget,
  type OpenAiCredentialAccess,
} from "../execution-access.js";
export { DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS } from "../execution-access.js";
import { armInvocationDeadline } from "./invocation-deadline.js";
import type { CodexAppServerApprovalPolicy } from "../codex-app-server.js";
import { DEFAULT_OPENAI_MODEL } from "../model-config.js";
import {
  CodexAppServerJsonRpcClient,
  type CodexAppServerJsonRpcError,
  type CodexAppServerJsonRpcNotification,
  type CodexAppServerJsonRpcServerRequest,
  CodexAppServerProtocolError,
} from "./json-rpc.js";
import {
  CodexAppServerInvocation,
  CodexAppServerLifecycleError,
  type CodexAppServerLifecycleIncident,
} from "./invocation-lifecycle.js";
import {
  CodexAppServerAdmissionError,
  type CodexAppServerInvocationCoordinator,
  type CodexAppServerInvocationLease,
} from "./invocation-coordinator.js";
import {
  createCodexAppServerRuntimeObserver,
  type CodexAppServerRuntimeTelemetryOptions,
} from "./runtime-telemetry.js";
import {
  createReadOnlySandboxPolicy,
  createWorkspaceWriteSandboxPolicy,
} from "./sandbox-policy.js";
import { resolveCodexAppServerModelProvider } from "./provider-config.js";
import {
  buildCodexAppServerTurnInput,
  resolveCodexAppServerContextRuntimeHint,
  resolveCodexAppServerSkillInputs,
  CodexAppServerSkillSelectionError,
  type CodexAppServerAgentContextRuntime,
  type CodexAppServerContextRuntimeHint,
  type CodexAppServerSkillInput,
  type CodexAppServerSkillSelectionName,
} from "./skills.js";
import {
  compactText,
  containsKnownSecret,
  collectAgentText,
  notificationMatchesTurn,
  extractServerRequestMethod,
  isApiKeyAccount,
  readThreadId,
  readTurnError,
  readTurnId,
  readTurnStatus,
  redactWithKnownValues,
} from "./runtime-helpers.js";
import { extractCodexInvocationTokenUsage, type OpenAiTokenUsage } from "../token-usage.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_WEB_SEARCH_MODE = "live";
export type CodexAppServerApprovalsReviewer = "user" | "auto_review" | "guardian_subagent";
const DEFAULT_WORKSPACE_WRITE_APPROVAL_POLICY: CodexAppServerApprovalPolicy = "on-request";
const DEFAULT_WORKSPACE_WRITE_APPROVALS_REVIEWER: CodexAppServerApprovalsReviewer = "auto_review";
const WORKSPACE_WRITE_APPROVALS_REVIEWER_ENV = "TUTTI_CODEX_APPROVALS_REVIEWER";

export type CodexAppServerApprovalResponse =
  | { kind: "result"; result: unknown }
  | { kind: "error"; error: CodexAppServerJsonRpcError };

export type CodexAppServerApprovalHandler = (input: {
  request: CodexAppServerJsonRpcServerRequest;
  context: {
    workspaceRoot: string;
    codexHome: string;
    tuttiHome?: string;
    builtInSkillsRoot?: string;
    taskId?: TaskId;
    activityRef?: ActivityRef;
    turnTimeoutMs: number;
    sensitiveValues: readonly string[];
  };
}) => Promise<CodexAppServerApprovalResponse>;

export type CodexAppServerWorkspaceWriteRunInput<TOutput> = OpenAiCredentialAccess & {
  apiBaseUrl?: string;
  defaultModel?: string;
  workspaceRoot: string;
  prompt: string;
  outputSchema?: unknown;
  validateOutput?: (value: unknown) => value is TOutput;
  sandboxMode?: "danger-full-access" | "workspace-write" | "read-only";
  session?: {
    codexHome: string;
    threadId?: string;
    unarchive?: boolean;
    onThreadReady?: (threadId: string) => void | Promise<void>;
    archiveAfterTurn?: (output: TOutput) => boolean;
    onThreadArchived?: () => void | Promise<void>;
    onThreadArchiveFailure?: () => void | Promise<void>;
  };
  networkAccess?: boolean;
  webSearchMode?: "disabled" | "cached" | "live";
  approvalPolicy?: CodexAppServerApprovalPolicy;
  approvalsReviewer?: CodexAppServerApprovalsReviewer;
  skillSelectionName?: CodexAppServerSkillSelectionName;
  tuttiHome?: string;
  userSkillsRoot?: string;
  builtInSkillsRoot?: string;
  agentContext?: CodexAppServerAgentContextRuntime;
  approvalHandler?: CodexAppServerApprovalHandler;
  approvalContext?: {
    workspaceRoot?: string;
    taskId?: TaskId;
    activityRef?: ActivityRef;
  };
  strictLeakCheck?: boolean;
  codexCommand?: string;
  requestTimeoutMs?: number;
  turnTimeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
  runtimeTelemetry?: CodexAppServerRuntimeTelemetryOptions;
  onLifecycleIncident?: (incident: CodexAppServerLifecycleIncident) => void;
  invocationCoordinator?: CodexAppServerInvocationCoordinator;
  /** @internal Set only by the coordinator wrapper. */
  invocationLease?: CodexAppServerInvocationLease;
  /** @internal Overall deadline supplied by the managed credential wrapper. */
  invocationDeadline?: number;
};

export type CodexAppServerWorkspaceWriteRunResult<TOutput> = {
  output: TOutput;
  thread_id: string;
  model: string;
  turn_status: "completed";
  notification_count: number;
  agent_message_event_count: number;
  server_request_methods: string[];
  stderr_had_output: boolean;
  stderr_excerpt: string;
  usage?: OpenAiTokenUsage;
};

export type CodexAppServerWorkspaceWriteRunErrorDetails = {
  turn_start_state?: "not_started" | "start_requested" | "terminal";
  turn_status?: string;
  turn_error_message?: string;
  turn_error_code?: string;
  turn_error_http_status?: number;
  turn_timeout_ms?: number;
  last_activity_at?: string;
  notification_count?: number;
  server_request_methods?: string[];
  notification_methods?: string[];
  agent_message_excerpt?: string;
  agent_output?: string;
  stderr_excerpt?: string;
};

export class CodexAppServerWorkspaceWriteRunError extends Error {
  constructor(
    public readonly code:
      | "app_server_protocol_error"
      | "auth_failed"
      | "thread_start_failed"
      | "turn_failed"
      | "turn_timeout"
      | "unexpected_server_request"
      | "skill_selection_failed"
      | "output_parse_failed"
      | "output_validation_failed"
      | "secret_leak_detected"
      | "process_lifecycle_failed"
      | "admission_unavailable"
      | "session_unavailable",
    message: string,
    public readonly details: CodexAppServerWorkspaceWriteRunErrorDetails = {},
  ) {
    super(message);
    this.name = "CodexAppServerWorkspaceWriteRunError";
  }
}

function workspaceWriteWebSearchMode(input: {
  networkAccess?: boolean;
  webSearchMode?: "disabled" | "cached" | "live";
}) {
  if (input.networkAccess === false) {
    return "disabled";
  }

  return input.webSearchMode ?? DEFAULT_WEB_SEARCH_MODE;
}

function buildWorkspaceWriteThreadConfig(input: {
  networkAccess?: boolean;
  webSearchMode?: "disabled" | "cached" | "live";
}) {
  return {
    web_search: workspaceWriteWebSearchMode(input),
  };
}

function isCodexAppServerApprovalsReviewer(
  value: string,
): value is CodexAppServerApprovalsReviewer {
  return value === "user" || value === "auto_review" || value === "guardian_subagent";
}

function resolveWorkspaceWriteApprovalsReviewer(input: {
  explicit?: CodexAppServerApprovalsReviewer;
  env?: NodeJS.ProcessEnv;
}): CodexAppServerApprovalsReviewer {
  if (input.explicit !== undefined) {
    return input.explicit;
  }

  const raw = input.env?.[WORKSPACE_WRITE_APPROVALS_REVIEWER_ENV]?.trim();
  if (raw === undefined || raw === "") {
    return DEFAULT_WORKSPACE_WRITE_APPROVALS_REVIEWER;
  }

  if (isCodexAppServerApprovalsReviewer(raw)) {
    return raw;
  }

  throw new CodexAppServerWorkspaceWriteRunError(
    "app_server_protocol_error",
    `${WORKSPACE_WRITE_APPROVALS_REVIEWER_ENV} must be one of: user, auto_review, guardian_subagent.`,
  );
}

function isTurnWaitTimeout(error: unknown): error is CodexAppServerProtocolError {
  return (
    error instanceof CodexAppServerProtocolError &&
    (error.code === "notification_timeout" || error.code === "server_request_timeout")
  );
}

function workspaceWriteTimeoutDetails(input: {
  client: CodexAppServerJsonRpcClient;
  turnTimeoutMs: number;
  sensitiveValues: string[];
}): CodexAppServerWorkspaceWriteRunErrorDetails {
  const details: CodexAppServerWorkspaceWriteRunErrorDetails = {
    turn_timeout_ms: input.turnTimeoutMs,
    notification_count: input.client.notifications.length,
    server_request_methods: input.client.serverRequests.map(extractServerRequestMethod),
    notification_methods: input.client.notifications
      .map((notification) => notification.method)
      .slice(-20),
    stderr_excerpt: redactWithKnownValues(input.client.stderr, input.sensitiveValues).slice(0, 500),
  };
  if (input.client.lastActivityAt !== undefined) {
    details.last_activity_at = input.client.lastActivityAt;
  }

  return details;
}

function isUnsupportedApprovalResponse(response: CodexAppServerApprovalResponse): boolean {
  return (
    response.kind === "error" &&
    (response.error.code === "unsupported_approval_request" ||
      response.error.code === "approval_already_pending")
  );
}

async function waitForWorkspaceWriteTurnCompletion(input: {
  threadId: string;
  turnId: string | null;
  notificationOffset: number;
  client: CodexAppServerJsonRpcClient;
  turnTimeoutMs: number;
  sensitiveValues: string[];
  approvalHandler?: CodexAppServerApprovalHandler;
  approvalContext: {
    workspaceRoot: string;
    codexHome: string;
    tuttiHome?: string;
    builtInSkillsRoot?: string;
    taskId?: TaskId;
    activityRef?: ActivityRef;
    sensitiveValues: readonly string[];
  };
}): Promise<CodexAppServerJsonRpcNotification> {
  const deadline = Date.now() + input.turnTimeoutMs;

  for (;;) {
    const remainingMs = Math.max(1, deadline - Date.now());
    const turnCompletedPromise = input.client.waitForNotification(
      (notification) =>
        notification.method === "turn/completed" &&
        input.client.notifications.indexOf(notification) >= input.notificationOffset &&
        notificationMatchesTurn(notification, input),
      remainingMs,
    );
    const serverRequestPromise = input.client.waitForServerRequest(remainingMs);
    let completedOrRequest:
      | { kind: "completed"; notification: Awaited<typeof turnCompletedPromise> }
      | { kind: "server_request"; request: Awaited<typeof serverRequestPromise> };
    try {
      completedOrRequest = await Promise.race([
        turnCompletedPromise.then((notification) => ({
          kind: "completed" as const,
          notification,
        })),
        serverRequestPromise.then((request) => ({
          kind: "server_request" as const,
          request,
        })),
      ]);
    } catch (error) {
      if (isTurnWaitTimeout(error)) {
        throw new CodexAppServerWorkspaceWriteRunError(
          "turn_timeout",
          "Codex app-server turn timed out before completion or an interactive server request.",
          workspaceWriteTimeoutDetails({
            client: input.client,
            turnTimeoutMs: input.turnTimeoutMs,
            sensitiveValues: input.sensitiveValues,
          }),
        );
      }

      throw error;
    }

    if (completedOrRequest.kind === "completed") {
      return completedOrRequest.notification;
    }

    if (input.approvalHandler === undefined) {
      throw new CodexAppServerWorkspaceWriteRunError(
        "unexpected_server_request",
        `Codex app-server requested interactive handling: ${completedOrRequest.request.method}`,
      );
    }

    const response = await input.approvalHandler({
      request: completedOrRequest.request,
      context: {
        ...input.approvalContext,
        turnTimeoutMs: Math.max(1, deadline - Date.now()),
      },
    });
    if (isUnsupportedApprovalResponse(response)) {
      throw new CodexAppServerWorkspaceWriteRunError(
        "unexpected_server_request",
        `Codex app-server requested unsupported interactive handling: ${completedOrRequest.request.method}`,
      );
    }

    if (response.kind === "result") {
      input.client.respondToServerRequest(completedOrRequest.request.id, response.result);
    } else {
      input.client.rejectServerRequest(completedOrRequest.request.id, response.error);
    }
  }
}

function parseWorkspaceWriteStructuredJson(text: string): unknown {
  try {
    return parseStructuredJson(text);
  } catch (error) {
    if (!(error instanceof StructuredJsonError)) throw error;
    throw new CodexAppServerWorkspaceWriteRunError(
      "output_parse_failed",
      "Codex app-server did not return one complete JSON result.",
    );
  }
}

export async function runCodexAppServerWorkspaceWriteRun<TOutput>(
  options: CodexAppServerWorkspaceWriteRunInput<TOutput>,
): Promise<CodexAppServerWorkspaceWriteRunResult<TOutput>> {
  if (options.invocationCoordinator !== undefined && options.invocationLease === undefined) {
    let lease: CodexAppServerInvocationLease;
    try {
      lease = await options.invocationCoordinator.acquire();
    } catch (error) {
      throw new CodexAppServerWorkspaceWriteRunError(
        "admission_unavailable",
        error instanceof CodexAppServerAdmissionError
          ? error.message
          : "Codex app-server admission is unavailable.",
      );
    }
    try {
      return await runCodexAppServerWorkspaceWriteRun({
        ...options,
        invocationLease: lease,
      });
    } finally {
      lease.release();
    }
  }

  if (options.invocationLease?.isClosing?.()) {
    throw new CodexAppServerWorkspaceWriteRunError(
      "admission_unavailable",
      "Codex app-server admission is closed.",
    );
  }
  if (options.credentialLease !== undefined) {
    const { credentialLease, ...invocation } = options;
    const budget = managedInvocationBudget(
      options.turnTimeoutMs ?? DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS,
    );
    return credentialLease(budget, (apiKey) =>
      runCodexAppServerWorkspaceWriteRun({
        ...invocation,
        apiKey,
        invocationDeadline: Date.now() + budget,
      }),
    );
  }
  let skillInputs: CodexAppServerSkillInput[];
  let contextRuntimeHint: CodexAppServerContextRuntimeHint | undefined;
  try {
    skillInputs = resolveCodexAppServerSkillInputs({
      ...(options.skillSelectionName === undefined
        ? {}
        : { selectionName: options.skillSelectionName }),
      ...(options.userSkillsRoot === undefined ? {} : { userSkillsRoot: options.userSkillsRoot }),
      ...(options.builtInSkillsRoot === undefined
        ? {}
        : { builtInSkillsRoot: options.builtInSkillsRoot }),
    });
    contextRuntimeHint = resolveCodexAppServerContextRuntimeHint({
      ttlMs: managedInvocationBudget(options.turnTimeoutMs ?? DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS),
      ...(options.approvalContext?.activityRef === undefined
        ? {}
        : { activityRef: options.approvalContext.activityRef }),
      ...(options.skillSelectionName === undefined
        ? {}
        : { selectionName: options.skillSelectionName }),
      ...(options.agentContext === undefined ? {} : { agentContext: options.agentContext }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CodexAppServerWorkspaceWriteRunError(
      error instanceof CodexAppServerSkillSelectionError
        ? "skill_selection_failed"
        : "app_server_protocol_error",
      redactWithKnownValues(message, [
        options.apiKey,
        options.workspaceRoot,
        options.tuttiHome ?? "",
        options.userSkillsRoot ?? "",
        options.builtInSkillsRoot ?? "",
      ]),
    );
  }

  const connectorOverrides = officialConnectorOverrides(options);
  const model = options.defaultModel ?? DEFAULT_OPENAI_MODEL;
  const tempRoot = mkdtempSync(join(tmpdir(), "tutti-codex-workspace-write-run-"));
  const codexHome = options.session?.codexHome ?? join(tempRoot, "codex-home");
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS;
  const networkEnabled = options.networkAccess ?? true;
  const sandboxMode = options.sandboxMode ?? "danger-full-access";
  const approvalPolicy =
    options.approvalPolicy ??
    (sandboxMode === "workspace-write" ? DEFAULT_WORKSPACE_WRITE_APPROVAL_POLICY : "never");
  const approvalsReviewer = resolveWorkspaceWriteApprovalsReviewer({
    ...(options.approvalsReviewer === undefined ? {} : { explicit: options.approvalsReviewer }),
    env: options.baseEnv ?? process.env,
  });
  const modelProvider = resolveCodexAppServerModelProvider(options);

  const { managedProcess, transport } = await startCodexAppServerProcess({
    ...options,
    codexHome,
    tempRoot,
    configOverrides: connectorOverrides,
  });
  const child = managedProcess.child;
  const runtimeObserver =
    options.runtimeTelemetry === undefined
      ? undefined
      : createCodexAppServerRuntimeObserver(options.runtimeTelemetry);
  const client = new CodexAppServerJsonRpcClient(child, {
    ...(runtimeObserver === undefined
      ? {}
      : {
          onNotification: runtimeObserver.notification,
          onServerRequest: runtimeObserver.serverRequest,
        }),
  });
  const invocation = new CodexAppServerInvocation({
    managedProcess,
    tempRoot,
    closeProtocol: async () => {
      try {
        client.close();
      } finally {
        await transport.close();
      }
    },
    ...(options.onLifecycleIncident === undefined
      ? {}
      : { onIncident: options.onLifecycleIncident }),
  });
  options.invocationLease?.setCloser(() => invocation.close());
  const disarmDeadline = armInvocationDeadline(invocation, options.invocationDeadline);
  const sensitiveValues = [
    options.apiKey,
    transport.apiKey,
    tempRoot,
    codexHome,
    options.workspaceRoot,
    options.tuttiHome ?? "",
    options.userSkillsRoot ?? "",
    options.builtInSkillsRoot ?? "",
    ...(contextRuntimeHint?.sensitiveValues ?? []),
    ...skillInputs.flatMap((skill) => [skill.path, dirname(skill.path)]),
  ];
  const strictLeakCheckValues = [
    options.apiKey,
    transport.apiKey,
    ...(contextRuntimeHint?.sensitiveValues ?? []),
  ];

  let primaryError: CodexAppServerWorkspaceWriteRunError | undefined;
  let runResult!: CodexAppServerWorkspaceWriteRunResult<TOutput>;
  let lifecycleError: unknown;
  let turnStartState: "not_started" | "start_requested" | "terminal" = "not_started";
  try {
    const sourceInput = prepareModelSourceInput(options.prompt, tempRoot);
    await client.request(
      "initialize",
      {
        clientInfo: {
          name: "tutti-workspace-write-run",
          title: "Tenso Workspace-write Run",
          version: "0.0.0",
        },
        capabilities: {
          experimentalApi: false,
        },
      },
      requestTimeoutMs,
    );
    client.notify("initialized");
    assertOfficialConnectorConfiguration(
      await client.request(
        "config/read",
        { includeLayers: false, cwd: options.workspaceRoot },
        requestTimeoutMs,
      ),
      options,
    );

    const loginResponse = await client.request(
      "account/login/start",
      {
        type: "apiKey",
        apiKey: transport.apiKey,
      },
      requestTimeoutMs,
    );
    if (!isApiKeyAccount(loginResponse)) {
      throw new CodexAppServerWorkspaceWriteRunError(
        "auth_failed",
        "Codex app-server did not accept API key auth.",
      );
    }

    await discoverCodexAppServerSkills({
      client,
      cwd: options.workspaceRoot,
      skills: skillInputs,
      requestTimeoutMs,
    });

    let threadId: string | null;
    if (options.session?.threadId === undefined) {
      const threadStartResponse = await client.request(
        "thread/start",
        {
          cwd: options.workspaceRoot,
          model,
          modelProvider,
          approvalPolicy,
          approvalsReviewer,
          sandbox: sandboxMode,
          config: buildWorkspaceWriteThreadConfig(options),
          ephemeral: options.session === undefined,
          experimentalRawEvents: false,
          persistExtendedHistory: false,
        },
        requestTimeoutMs,
      );
      threadId = readThreadId(threadStartResponse);
    } else {
      if (options.session.unarchive === true) {
        await client.request(
          "thread/unarchive",
          { threadId: options.session.threadId },
          requestTimeoutMs,
        );
      }
      const threadResumeResponse = await client.request(
        "thread/resume",
        {
          threadId: options.session.threadId,
          cwd: options.workspaceRoot,
          model,
          modelProvider,
          approvalPolicy,
          approvalsReviewer,
          sandbox: sandboxMode,
          config: buildWorkspaceWriteThreadConfig(options),
        },
        requestTimeoutMs,
      );
      threadId = readThreadId(threadResumeResponse) ?? options.session.threadId;
    }
    if (threadId === null) {
      throw new CodexAppServerWorkspaceWriteRunError(
        "thread_start_failed",
        "Codex app-server did not return a thread id.",
      );
    }
    await options.session?.onThreadReady?.(threadId);

    turnStartState = "start_requested";
    const notificationOffset = client.notifications.length;
    const turnStartResponse = await client.request(
      "turn/start",
      {
        threadId,
        input: buildCodexAppServerTurnInput({
          prompt: sourceInput.prompt,
          skills: skillInputs,
          ...(contextRuntimeHint === undefined ? {} : { runtimeHints: [contextRuntimeHint.text] }),
        }),
        cwd: options.workspaceRoot,
        approvalPolicy,
        approvalsReviewer,
        sandboxPolicy:
          sandboxMode === "read-only"
            ? createReadOnlySandboxPolicy({ networkEnabled })
            : sandboxMode === "danger-full-access"
              ? { type: "dangerFullAccess" }
              : createWorkspaceWriteSandboxPolicy(options.workspaceRoot, {
                  networkEnabled,
                }),
        model,
        modelProvider,
        ...(options.outputSchema === undefined ? {} : { outputSchema: options.outputSchema }),
      },
      requestTimeoutMs,
    );

    const startedTurnId = readTurnId(turnStartResponse);
    const turnCompletedNotification = await waitForWorkspaceWriteTurnCompletion({
      threadId,
      turnId: startedTurnId,
      notificationOffset,
      client,
      turnTimeoutMs,
      sensitiveValues,
      ...(options.approvalHandler === undefined
        ? {}
        : { approvalHandler: options.approvalHandler }),
      approvalContext: {
        workspaceRoot: options.approvalContext?.workspaceRoot ?? options.workspaceRoot,
        codexHome,
        ...(options.tuttiHome === undefined ? {} : { tuttiHome: options.tuttiHome }),
        ...(options.builtInSkillsRoot === undefined
          ? {}
          : { builtInSkillsRoot: options.builtInSkillsRoot }),
        ...(options.approvalContext?.taskId === undefined
          ? {}
          : { taskId: options.approvalContext.taskId }),
        ...(options.approvalContext?.activityRef === undefined
          ? {}
          : { activityRef: options.approvalContext.activityRef }),
        sensitiveValues,
      },
    });
    turnStartState = "terminal";

    if (client.serverRequests.length > 0) {
      const unresolved = client.serverRequests.find((request) =>
        client.isServerRequestPending(request.id),
      );
      if (unresolved !== undefined) {
        throw new CodexAppServerWorkspaceWriteRunError(
          "unexpected_server_request",
          `Codex app-server requested interactive handling: ${unresolved.method}`,
        );
      }
    }

    const turnStatus = readTurnStatus(turnCompletedNotification.params);
    if (turnStatus !== "completed") {
      await client.waitForOutputSettle({ quietMs: 25, maxWaitMs: 250 });
      const turnError = readTurnError(turnCompletedNotification.params);
      const agentText = collectAgentText(client.notifications.slice(notificationOffset), {
        threadId,
        turnId: startedTurnId,
      });
      const details: CodexAppServerWorkspaceWriteRunErrorDetails = {
        ...(turnStatus === null ? {} : { turn_status: turnStatus }),
        ...(turnError.message === undefined
          ? {}
          : { turn_error_message: redactWithKnownValues(turnError.message, sensitiveValues) }),
        ...(turnError.code === undefined ? {} : { turn_error_code: turnError.code }),
        ...(turnError.httpStatus === undefined
          ? {}
          : { turn_error_http_status: turnError.httpStatus }),
        ...(turnStatus === "failed" ? transport.readFailureDetails() : undefined),
        server_request_methods: client.serverRequests.map(extractServerRequestMethod),
        notification_methods: client.notifications
          .map((notification) => notification.method)
          .slice(-20),
        agent_message_excerpt: compactText(redactWithKnownValues(agentText, sensitiveValues), 500),
        stderr_excerpt: redactWithKnownValues(client.stderr, sensitiveValues).slice(0, 500),
      };
      const detailSuffix =
        details.turn_error_message === undefined ? "" : `: ${details.turn_error_message}`;
      throw new CodexAppServerWorkspaceWriteRunError(
        "turn_failed",
        `Codex app-server turn did not complete successfully: ${
          turnStatus ?? "unknown"
        }${detailSuffix}`,
        details,
      );
    }

    await client.waitForOutputSettle({ quietMs: 25, maxWaitMs: 250 });

    const agentText = collectAgentText(client.notifications.slice(notificationOffset), {
      threadId,
      turnId: startedTurnId,
    });
    let output: TOutput;
    if (options.outputSchema === undefined && options.validateOutput === undefined) {
      output = agentText as TOutput;
    } else {
      if (options.outputSchema === undefined || options.validateOutput === undefined) {
        throw new CodexAppServerWorkspaceWriteRunError(
          "output_validation_failed",
          "Codex app-server structured output configuration is incomplete.",
        );
      }
      let parsed: unknown;
      try {
        parsed = parseWorkspaceWriteStructuredJson(agentText);
      } catch (error) {
        if (error instanceof CodexAppServerWorkspaceWriteRunError) {
          throw new CodexAppServerWorkspaceWriteRunError(error.code, error.message, {
            ...error.details,
            agent_output: redactWithKnownValues(agentText, sensitiveValues).slice(0, 16_000),
          });
        }
        throw error;
      }
      if (!options.validateOutput(parsed)) {
        throw new CodexAppServerWorkspaceWriteRunError(
          "output_validation_failed",
          "Codex app-server structured output did not match the expected schema.",
          {
            agent_output: redactWithKnownValues(agentText, sensitiveValues).slice(0, 16_000),
          },
        );
      }
      output = parsed;
    }

    const rawOutput = `${client.rawStdout}\n${client.stderr}`;
    if (options.strictLeakCheck === true && containsKnownSecret(rawOutput, strictLeakCheckValues)) {
      throw new CodexAppServerWorkspaceWriteRunError(
        "secret_leak_detected",
        "Codex app-server output contained a sensitive runtime value.",
      );
    }

    const usage = extractCodexInvocationTokenUsage(
      client.notifications,
      threadId,
      startedTurnId === null ? [] : [startedTurnId],
    );

    if (options.session?.archiveAfterTurn?.(output) === true) {
      try {
        await client.request("thread/archive", { threadId }, requestTimeoutMs);
        await options.session.onThreadArchived?.();
      } catch {
        await options.session.onThreadArchiveFailure?.();
      }
    }

    runResult = {
      output,
      thread_id: threadId,
      model,
      turn_status: "completed",
      notification_count: client.notifications.length,
      agent_message_event_count: client.notifications.filter(
        (notification) =>
          notification.method === "item/agentMessage/delta" ||
          notification.method === "item/completed",
      ).length,
      server_request_methods: client.serverRequests.map(extractServerRequestMethod),
      stderr_had_output: client.stderr.length > 0,
      stderr_excerpt: redactWithKnownValues(client.stderr, sensitiveValues).slice(0, 500),
      ...(usage === undefined ? {} : { usage }),
    };
  } catch (error) {
    if (error instanceof CodexAppServerWorkspaceWriteRunError) {
      primaryError = new CodexAppServerWorkspaceWriteRunError(error.code, error.message, {
        ...error.details,
        turn_start_state: turnStartState,
      });
    } else if (error instanceof CodexAppServerProtocolError) {
      primaryError = new CodexAppServerWorkspaceWriteRunError(
        "app_server_protocol_error",
        redactWithKnownValues(error.message, sensitiveValues),
        { turn_start_state: turnStartState },
      );
    } else {
      const message = error instanceof Error ? error.message : String(error);
      primaryError = new CodexAppServerWorkspaceWriteRunError(
        error instanceof CodexAppServerSkillSelectionError
          ? "skill_selection_failed"
          : "app_server_protocol_error",
        redactWithKnownValues(message, sensitiveValues),
        { turn_start_state: turnStartState },
      );
    }
  } finally {
    disarmDeadline();
    runtimeObserver?.flush();
    try {
      await invocation.close();
    } catch (error) {
      invocation.reportProcessTerminationFailure(error);
      lifecycleError = error;
    }
  }
  if (primaryError !== undefined) {
    throw primaryError;
  }
  if (lifecycleError !== undefined) {
    throw new CodexAppServerWorkspaceWriteRunError(
      "process_lifecycle_failed",
      lifecycleError instanceof CodexAppServerLifecycleError
        ? lifecycleError.message
        : "Codex app-server process lifecycle did not close cleanly.",
      { turn_start_state: turnStartState },
    );
  }
  return runResult;
}
