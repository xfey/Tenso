import { startCodexAppServerProcess } from "./start-process.js";
import { DEFAULT_PROCEDURE_TIMEOUT_MS } from "../execution-access.js";
import { prepareModelSourceInput } from "./source-input.js";
import {
  officialConnectorOverrides,
  assertOfficialConnectorConfiguration,
} from "../../../connectors/index.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { discoverCodexAppServerSkills } from "./skill-discovery.js";
import { managedInvocationBudget, type OpenAiCredentialAccess } from "../execution-access.js";
import { armInvocationDeadline } from "./invocation-deadline.js";
import {
  providerInvocationFailureCounters,
  reportProviderInvocationProgress,
  type ProviderInvocationProgressObserver,
} from "../../invocation-progress.js";
import { DEFAULT_OPENAI_MODEL } from "../model-config.js";
import { CodexAppServerJsonRpcClient, CodexAppServerProtocolError } from "./json-rpc.js";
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
import { createReadOnlySandboxPolicy } from "./sandbox-policy.js";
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
  containsKnownSecret,
  collectAgentText,
  notificationMatchesTurn,
  extractServerRequestMethod,
  findJsonObjectCandidates,
  isRecord,
  isApiKeyAccount,
  readThreadId,
  readTurnError,
  readTurnId,
  readTurnStatus,
  redactWithKnownValues,
  compactText,
} from "./runtime-helpers.js";
import { extractCodexInvocationTokenUsage, type OpenAiTokenUsage } from "../token-usage.js";

import { parseStructuredJson, StructuredJsonError } from "../structured-json.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_TURN_TIMEOUT_MS = DEFAULT_PROCEDURE_TIMEOUT_MS;
const DEFAULT_WEB_SEARCH_MODE = "live";

export type CodexAppServerWebSearchMode = "disabled" | "cached" | "live";

export type CodexAppServerReadOnlyProcedureInput<TOutput> = OpenAiCredentialAccess & {
  onProgress?: ProviderInvocationProgressObserver;
  apiBaseUrl?: string;
  defaultModel?: string;
  workspaceRoot: string;
  appServerCwd?: string;
  readablePaths?: string[];
  /** File-only workflows must not accept an answer produced without a filesystem tool attempt. */
  requireFileToolUse?: boolean;
  prompt: string;
  outputSchema: unknown;
  validateOutput: (value: unknown) => value is TOutput;
  /** One format-only turn after a completed invalid result; shares the original deadline. */
  structuredOutputRepairPrompt?: string;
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
  webSearchMode?: CodexAppServerWebSearchMode;
  skillSelectionName?: CodexAppServerSkillSelectionName;
  tuttiHome?: string;
  userSkillsRoot?: string;
  builtInSkillsRoot?: string;
  agentContext?: CodexAppServerAgentContextRuntime;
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

export type CodexAppServerReadOnlyProcedureResult<TOutput> = {
  output: TOutput;
  thread_id: string;
  model: string;
  turn_status: "completed";
  notification_count: number;
  agent_message_event_count: number;
  server_request_methods: string[];
  git_status_unchanged: true;
  stderr_had_output: boolean;
  stderr_excerpt: string;
  usage?: OpenAiTokenUsage;
};

export type CodexAppServerReadOnlyProcedureErrorDetails = {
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
  stderr_excerpt?: string;
  output_parse_reason?: "no_json_object" | "malformed_json";
  agent_output_chars?: number;
  json_candidate_count?: number;
  agent_message_count?: number;
  completed_tool_count?: number;
  file_tool_count?: number;
};

export class CodexAppServerReadOnlyProcedureError extends Error {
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
      | "file_read_not_observed"
      | "write_detected"
      | "secret_leak_detected"
      | "process_lifecycle_failed"
      | "admission_unavailable",
    message: string,
    public readonly details: CodexAppServerReadOnlyProcedureErrorDetails = {},
  ) {
    super(message);
    this.name = "CodexAppServerReadOnlyProcedureError";
  }
}

export function resolveReadOnlyWebSearchMode(input: {
  networkAccess?: boolean;
  webSearchMode?: CodexAppServerWebSearchMode;
}): CodexAppServerWebSearchMode {
  if (input.networkAccess === false) {
    return "disabled";
  }

  return input.webSearchMode ?? DEFAULT_WEB_SEARCH_MODE;
}

export function buildReadOnlyThreadConfig(input: {
  networkAccess?: boolean;
  webSearchMode?: CodexAppServerWebSearchMode;
}) {
  return {
    web_search: resolveReadOnlyWebSearchMode(input),
  };
}

function readGitStatus(repoRoot: string): string {
  return execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
}

function isTurnWaitTimeout(error: unknown): error is CodexAppServerProtocolError {
  return (
    error instanceof CodexAppServerProtocolError &&
    (error.code === "notification_timeout" || error.code === "server_request_timeout")
  );
}

function readOnlyTimeoutDetails(input: {
  client: CodexAppServerJsonRpcClient;
  turnTimeoutMs: number;
  sensitiveValues: string[];
}): CodexAppServerReadOnlyProcedureErrorDetails {
  const details: CodexAppServerReadOnlyProcedureErrorDetails = {
    turn_timeout_ms: input.turnTimeoutMs,
    notification_count: input.client.notifications.length,
    completed_tool_count: structuredOutputDetails(input.client, "").completed_tool_count ?? 0,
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

export function parseCodexAppServerStructuredJson(text: string): unknown {
  try {
    return parseStructuredJson(text);
  } catch (error) {
    if (!(error instanceof StructuredJsonError)) throw error;
    throw new CodexAppServerReadOnlyProcedureError(
      "output_parse_failed",
      "Codex app-server did not return one complete JSON result.",
      {
        output_parse_reason: error.reason,
        agent_output_chars: text.length,
        json_candidate_count: error.candidateCount,
      },
    );
  }
}

/** Counts only; model text, tool arguments and stderr never enter structured diagnostics. */
function structuredOutputDetails(
  client: CodexAppServerJsonRpcClient,
  text: string,
): CodexAppServerReadOnlyProcedureErrorDetails {
  const itemTypes = client.notifications.flatMap((notification) => {
    const params = notification.params;
    return notification.method === "item/completed" &&
      isRecord(params) &&
      isRecord(params.item) &&
      typeof params.item.type === "string"
      ? [params.item.type]
      : [];
  });
  return {
    turn_status: "completed",
    notification_count: client.notifications.length,
    notification_methods: client.notifications
      .map((notification) => notification.method)
      .slice(-20),
    server_request_methods: client.serverRequests.map(extractServerRequestMethod),
    agent_output_chars: text.length,
    json_candidate_count: findJsonObjectCandidates(text).length,
    agent_message_count: itemTypes.filter((type) => type === "agentMessage").length,
    completed_tool_count: itemTypes.filter((type) =>
      ["commandExecution", "mcpToolCall", "dynamicToolCall", "imageView", "webSearch"].includes(
        type,
      ),
    ).length,
    file_tool_count: itemTypes.filter((type) => ["commandExecution", "imageView"].includes(type))
      .length,
  };
}

export async function runCodexAppServerReadOnlyProcedure<TOutput>(
  options: CodexAppServerReadOnlyProcedureInput<TOutput>,
): Promise<CodexAppServerReadOnlyProcedureResult<TOutput>> {
  if (options.invocationCoordinator !== undefined && options.invocationLease === undefined) {
    reportProviderInvocationProgress(options.onProgress, { stage: "provider_queued" });
    let lease: CodexAppServerInvocationLease;
    try {
      lease = await options.invocationCoordinator.acquire();
    } catch (error) {
      throw new CodexAppServerReadOnlyProcedureError(
        "admission_unavailable",
        error instanceof CodexAppServerAdmissionError
          ? error.message
          : "Codex app-server admission is unavailable.",
      );
    }
    try {
      return await runCodexAppServerReadOnlyProcedure({
        ...options,
        invocationLease: lease,
      });
    } finally {
      lease.release();
    }
  }

  if (options.invocationLease?.isClosing?.()) {
    throw new CodexAppServerReadOnlyProcedureError(
      "admission_unavailable",
      "Codex app-server admission is closed.",
    );
  }
  if (options.credentialLease !== undefined) {
    const { credentialLease, ...invocation } = options;
    const budget = managedInvocationBudget(options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS);
    return credentialLease(budget, (apiKey) =>
      runCodexAppServerReadOnlyProcedure({
        ...invocation,
        apiKey,
        invocationDeadline: Date.now() + budget,
      }),
    );
  }
  reportProviderInvocationProgress(options.onProgress, { stage: "provider_started" });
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
      ttlMs: managedInvocationBudget(options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS),
      ...(options.runtimeTelemetry?.activityRef === undefined
        ? {}
        : { activityRef: options.runtimeTelemetry.activityRef }),
      ...(options.skillSelectionName === undefined
        ? {}
        : { selectionName: options.skillSelectionName }),
      ...(options.agentContext === undefined ? {} : { agentContext: options.agentContext }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CodexAppServerReadOnlyProcedureError(
      error instanceof CodexAppServerSkillSelectionError
        ? "skill_selection_failed"
        : "app_server_protocol_error",
      redactWithKnownValues(message, [
        options.apiKey,
        options.workspaceRoot,
        options.appServerCwd ?? "",
        options.tuttiHome ?? "",
        options.userSkillsRoot ?? "",
        options.builtInSkillsRoot ?? "",
      ]),
    );
  }

  if (contextRuntimeHint !== undefined)
    reportProviderInvocationProgress(options.onProgress, {
      stage: "context_ready",
      ...(contextRuntimeHint.invocation_ref === undefined
        ? {}
        : { invocation_ref: contextRuntimeHint.invocation_ref }),
    });
  const connectorOverrides = officialConnectorOverrides(options);
  const model = options.defaultModel ?? DEFAULT_OPENAI_MODEL;
  const tempRoot = mkdtempSync(join(tmpdir(), "tutti-codex-readonly-procedure-"));
  const codexHome = options.session?.codexHome ?? join(tempRoot, "codex-home");
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  const networkEnabled = options.networkAccess ?? true;
  const appServerCwd = options.appServerCwd ?? options.workspaceRoot;
  const readablePaths =
    options.readablePaths === undefined || options.readablePaths.length === 0
      ? [options.workspaceRoot]
      : options.readablePaths;
  const gitStatusBefore = readGitStatus(options.workspaceRoot);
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
    appServerCwd,
    ...readablePaths,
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

  let primaryError: CodexAppServerReadOnlyProcedureError | undefined;
  let procedureResult!: CodexAppServerReadOnlyProcedureResult<TOutput>;
  let lifecycleError: unknown;
  try {
    const sourceInput = prepareModelSourceInput(options.prompt, tempRoot);
    await client.request(
      "initialize",
      {
        clientInfo: {
          name: "tutti-readonly-procedure",
          title: "Tenso Read-only Procedure",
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
        { includeLayers: false, cwd: appServerCwd },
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
      throw new CodexAppServerReadOnlyProcedureError(
        "auth_failed",
        "Codex app-server did not accept API key auth.",
      );
    }

    await discoverCodexAppServerSkills({
      client,
      cwd: appServerCwd,
      skills: skillInputs,
      requestTimeoutMs,
    });
    reportProviderInvocationProgress(options.onProgress, {
      stage: "skills_ready",
      skill_count: skillInputs.length,
    });

    let threadId: string | null;
    if (options.session?.threadId === undefined) {
      const threadStartResponse = await client.request(
        "thread/start",
        {
          cwd: appServerCwd,
          model,
          modelProvider,
          approvalPolicy: "never",
          sandbox: "read-only",
          config: buildReadOnlyThreadConfig(options),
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
          cwd: appServerCwd,
          model,
          modelProvider,
          approvalPolicy: "never",
          sandbox: "read-only",
          config: buildReadOnlyThreadConfig(options),
        },
        requestTimeoutMs,
      );
      threadId = readThreadId(threadResumeResponse) ?? options.session.threadId;
    }
    if (threadId === null) {
      throw new CodexAppServerReadOnlyProcedureError(
        "thread_start_failed",
        "Codex app-server did not return a thread id.",
      );
    }
    await options.session?.onThreadReady?.(threadId);

    const invocationTurnIds: string[] = [];
    let parsed: unknown;
    let agentText = "";
    const turnDeadline = Date.now() + turnTimeoutMs;
    let correctingOutput = false;
    for (;;) {
      if (Date.now() >= turnDeadline) {
        throw new CodexAppServerReadOnlyProcedureError(
          "turn_timeout",
          "Codex app-server turn deadline elapsed.",
        );
      }
      const notificationOffset = client.notifications.length;
      const turnStartResponse = await client.request(
        "turn/start",
        {
          threadId,
          input: buildCodexAppServerTurnInput({
            prompt: correctingOutput ? options.structuredOutputRepairPrompt! : sourceInput.prompt,
            skills: correctingOutput ? [] : skillInputs,
            ...(!correctingOutput && contextRuntimeHint !== undefined
              ? { runtimeHints: [contextRuntimeHint.text] }
              : {}),
          }),
          cwd: appServerCwd,
          approvalPolicy: "never",
          sandboxPolicy: createReadOnlySandboxPolicy({
            networkEnabled: !correctingOutput && networkEnabled,
          }),
          model,
          modelProvider,
          outputSchema: options.outputSchema,
        },
        Math.min(requestTimeoutMs, Math.max(1, turnDeadline - Date.now())),
      );

      const startedTurnId = readTurnId(turnStartResponse);
      invocationTurnIds.push(startedTurnId ?? "");
      reportProviderInvocationProgress(options.onProgress, { stage: "turn_started" });
      const turnCompletedPromise = client.waitForNotification(
        (notification) =>
          notification.method === "turn/completed" &&
          client.notifications.indexOf(notification) >= notificationOffset &&
          notificationMatchesTurn(notification, { threadId, turnId: startedTurnId }),
        Math.max(1, turnDeadline - Date.now()),
      );
      const serverRequestPromise = client.waitForServerRequest(
        Math.max(1, turnDeadline - Date.now()),
      );
      let completedOrRequest:
        | { kind: "completed"; notification: Awaited<typeof turnCompletedPromise> }
        | { kind: "server_request"; request: Awaited<typeof serverRequestPromise> };
      try {
        completedOrRequest = await Promise.race([
          turnCompletedPromise.then((notification) => ({
            kind: "completed" as const,
            notification,
          })),
          serverRequestPromise.then((request) => ({ kind: "server_request" as const, request })),
        ]);
      } catch (error) {
        if (isTurnWaitTimeout(error)) {
          throw new CodexAppServerReadOnlyProcedureError(
            "turn_timeout",
            "Codex app-server turn timed out before completion or an interactive server request.",
            readOnlyTimeoutDetails({ client, turnTimeoutMs, sensitiveValues }),
          );
        }

        throw error;
      }

      if (completedOrRequest.kind === "server_request") {
        throw new CodexAppServerReadOnlyProcedureError(
          "unexpected_server_request",
          `Codex app-server requested interactive handling: ${completedOrRequest.request.method}`,
        );
      }

      if (client.serverRequests.length > 0) {
        throw new CodexAppServerReadOnlyProcedureError(
          "unexpected_server_request",
          `Codex app-server requested interactive handling: ${client.serverRequests[0]?.method ?? "unknown"}`,
        );
      }

      const turnStatus = readTurnStatus(completedOrRequest.notification.params);
      if (turnStatus !== "completed") {
        await client.waitForOutputSettle({ quietMs: 25, maxWaitMs: 250 });
        const turnError = readTurnError(completedOrRequest.notification.params);
        agentText = collectAgentText(client.notifications.slice(notificationOffset), {
          threadId,
          turnId: startedTurnId,
        });
        const details: CodexAppServerReadOnlyProcedureErrorDetails = {
          ...(turnStatus === null ? {} : { turn_status: turnStatus }),
          ...(turnError.message === undefined
            ? {}
            : { turn_error_message: redactWithKnownValues(turnError.message, sensitiveValues) }),
          ...(turnError.code === undefined ? {} : { turn_error_code: turnError.code }),
          ...(turnError.httpStatus === undefined
            ? {}
            : { turn_error_http_status: turnError.httpStatus }),
          ...(turnStatus === "failed" ? transport.readFailureDetails() : undefined),
          notification_count: client.notifications.length,
          server_request_methods: client.serverRequests.map(extractServerRequestMethod),
          notification_methods: client.notifications
            .slice(notificationOffset)
            .map((notification) => notification.method)
            .slice(-20),
          agent_message_excerpt: compactText(
            redactWithKnownValues(agentText, sensitiveValues),
            500,
          ),
          stderr_excerpt: redactWithKnownValues(client.stderr, sensitiveValues).slice(0, 500),
        };
        const detailSuffix =
          details.turn_error_message === undefined ? "" : `: ${details.turn_error_message}`;
        // Codex owns bounded HTTP/stream recovery inside this turn. Starting a
        // new turn here would reset that budget and repeat read-only tool work.
        throw new CodexAppServerReadOnlyProcedureError(
          "turn_failed",
          `Codex app-server turn did not complete successfully: ${
            turnStatus ?? "unknown"
          }${detailSuffix}`,
          details,
        );
      }

      await client.waitForOutputSettle({ quietMs: 25, maxWaitMs: 250 });

      agentText = collectAgentText(client.notifications.slice(notificationOffset), {
        threadId,
        turnId: startedTurnId,
      });
      reportProviderInvocationProgress(options.onProgress, {
        stage: "turn_completed",
        completed_tool_count: structuredOutputDetails(client, agentText).completed_tool_count ?? 0,
      });
      try {
        parsed = parseCodexAppServerStructuredJson(agentText);
        if (!options.validateOutput(parsed)) {
          throw new CodexAppServerReadOnlyProcedureError(
            "output_validation_failed",
            "Codex app-server structured output did not match the expected schema.",
          );
        }
        break;
      } catch (error) {
        if (!(error instanceof CodexAppServerReadOnlyProcedureError)) throw error;
        if (
          !correctingOutput &&
          options.structuredOutputRepairPrompt !== undefined &&
          (error.code === "output_parse_failed" || error.code === "output_validation_failed")
        ) {
          if (readGitStatus(options.workspaceRoot) !== gitStatusBefore) {
            throw new CodexAppServerReadOnlyProcedureError(
              "write_detected",
              "Codex app-server read-only Procedure changed the repository.",
            );
          }
          reportProviderInvocationProgress(options.onProgress, {
            ...providerInvocationFailureCounters({
              details: { ...structuredOutputDetails(client, agentText), ...error.details },
            }),
            stage: "output_repair_requested",
            reason_code: error.code,
          });
          correctingOutput = true;
          continue;
        }
        throw new CodexAppServerReadOnlyProcedureError(error.code, error.message, {
          ...structuredOutputDetails(client, agentText),
          ...error.details,
        });
      }
    }
    if (options.requireFileToolUse === true || sourceInput.chunked) {
      const details = structuredOutputDetails(client, agentText);
      if (details.file_tool_count === 0) {
        throw new CodexAppServerReadOnlyProcedureError(
          "file_read_not_observed",
          "Codex app-server did not attempt to inspect the summary source file.",
          details,
        );
      }
    }

    const gitStatusAfter = readGitStatus(options.workspaceRoot);
    if (gitStatusAfter !== gitStatusBefore) {
      throw new CodexAppServerReadOnlyProcedureError(
        "write_detected",
        "Codex app-server read-only Procedure changed the repository.",
      );
    }

    const rawOutput = `${client.rawStdout}\n${client.stderr}`;
    if (options.strictLeakCheck === true && containsKnownSecret(rawOutput, strictLeakCheckValues)) {
      throw new CodexAppServerReadOnlyProcedureError(
        "secret_leak_detected",
        "Codex app-server output contained a sensitive runtime value.",
      );
    }

    const usage = extractCodexInvocationTokenUsage(
      client.notifications,
      threadId,
      invocationTurnIds,
    );

    if (options.session?.archiveAfterTurn?.(parsed) === true) {
      try {
        await client.request("thread/archive", { threadId }, requestTimeoutMs);
        await options.session.onThreadArchived?.();
      } catch {
        await options.session.onThreadArchiveFailure?.();
      }
    }

    procedureResult = {
      output: parsed,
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
      git_status_unchanged: true,
      stderr_had_output: client.stderr.length > 0,
      stderr_excerpt: redactWithKnownValues(client.stderr, sensitiveValues).slice(0, 500),
      ...(usage === undefined ? {} : { usage }),
    };
  } catch (error) {
    if (error instanceof CodexAppServerReadOnlyProcedureError) {
      primaryError = error;
    } else if (error instanceof CodexAppServerSkillSelectionError) {
      primaryError = new CodexAppServerReadOnlyProcedureError(
        "skill_selection_failed",
        error.message,
      );
    } else if (error instanceof CodexAppServerProtocolError) {
      primaryError = new CodexAppServerReadOnlyProcedureError(
        "app_server_protocol_error",
        redactWithKnownValues(error.message, sensitiveValues),
      );
    } else {
      const message = error instanceof Error ? error.message : String(error);
      primaryError = new CodexAppServerReadOnlyProcedureError(
        "app_server_protocol_error",
        redactWithKnownValues(message, sensitiveValues),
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
    throw new CodexAppServerReadOnlyProcedureError(
      "process_lifecycle_failed",
      lifecycleError instanceof CodexAppServerLifecycleError
        ? lifecycleError.message
        : "Codex app-server process lifecycle did not close cleanly.",
    );
  }
  return procedureResult;
}
