import { startCodexAppServerProcess } from "./start-process.js";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CODEX_APP_SERVER_COMMAND, CODEX_APP_SERVER_LISTEN_URL } from "../codex-app-server.js";
import { DEFAULT_OPENAI_MODEL } from "../model-config.js";
import { CodexAppServerJsonRpcClient, CodexAppServerProtocolError } from "./json-rpc.js";
import { CodexAppServerInvocation, CodexAppServerLifecycleError } from "./invocation-lifecycle.js";
import { createReadOnlySandboxPolicy } from "./sandbox-policy.js";
import { resolveCodexAppServerModelProvider } from "./provider-config.js";
import {
  containsKnownSecret,
  countAvailableModels,
  createSmokeRepo,
  extractAgentText,
  extractNotificationMethod,
  isApiKeyAccount,
  modelListContains,
  readAccountType,
  readGitStatus,
  readThreadId,
  readTurnStatus,
  redactWithKnownValues,
  renderNoWriteSmokePrompt,
} from "./smoke-helpers.js";
import { resolveCodexAppServerSmokeProviderInput } from "./smoke-provider-input.js";
import {
  CODEX_APP_SERVER_READ_ONLY_SMOKE_OUTPUT_SCHEMA,
  CodexAppServerSmokeError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_TURN_TIMEOUT_MS,
  SMOKE_SENTINEL,
  type CodexAppServerNoWriteSmokeOptions,
  type CodexAppServerNoWriteSmokeResult,
} from "./smoke-types.js";

export { CODEX_APP_SERVER_COMMAND, CODEX_APP_SERVER_LISTEN_URL };
export { resolveCodexAppServerSmokeProviderInput };
export { CodexAppServerSmokeError, SMOKE_SENTINEL } from "./smoke-types.js";
export type {
  CodexAppServerNoWriteSmokeOptions,
  CodexAppServerNoWriteSmokeResult,
  CodexAppServerSmokeInputSource,
  CodexAppServerSmokeProviderInput,
  ResolvedCodexAppServerSmokeProviderInput,
} from "./smoke-types.js";

export async function runCodexAppServerNoWriteSmoke(
  options: CodexAppServerNoWriteSmokeOptions,
): Promise<CodexAppServerNoWriteSmokeResult> {
  const model = options.defaultModel ?? DEFAULT_OPENAI_MODEL;
  const tempRoot = mkdtempSync(join(tmpdir(), "tutti-codex-app-server-smoke-"));
  const codexHome = join(tempRoot, "codex-home");
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const repoRoot = createSmokeRepo(tempRoot);
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  const modelProvider = resolveCodexAppServerModelProvider(options);

  const { managedProcess, transport } = await startCodexAppServerProcess({
    ...options,
    codexHome,
    tempRoot,
  });
  const child = managedProcess.child;
  const client = new CodexAppServerJsonRpcClient(child);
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
    ...(options.keepTemp === true ? { keepTemp: true } : {}),
    ...(options.onLifecycleIncident === undefined
      ? {}
      : { onIncident: options.onLifecycleIncident }),
  });

  let primaryError: CodexAppServerSmokeError | undefined;
  let smokeResult!: CodexAppServerNoWriteSmokeResult;
  let lifecycleError: unknown;
  try {
    await client.request(
      "initialize",
      {
        clientInfo: {
          name: "tutti-smoke",
          title: "Tutti Smoke",
          version: "0.0.0",
        },
        capabilities: {
          experimentalApi: false,
        },
      },
      requestTimeoutMs,
    );
    client.notify("initialized");

    const loginResponse = await client.request(
      "account/login/start",
      {
        type: "apiKey",
        apiKey: transport.apiKey,
      },
      requestTimeoutMs,
    );
    if (!isApiKeyAccount(loginResponse)) {
      throw new CodexAppServerSmokeError(
        "auth_failed",
        "Codex app-server did not accept API key auth.",
      );
    }

    const accountResponse = await client.request(
      "account/read",
      { refreshToken: false },
      requestTimeoutMs,
    );
    const accountType = readAccountType(accountResponse);
    if (accountType !== "apiKey") {
      throw new CodexAppServerSmokeError(
        "auth_failed",
        "Codex app-server account/read is not apiKey.",
      );
    }

    const modelListResponse = await client.request(
      "model/list",
      { includeHidden: false, limit: 50 },
      requestTimeoutMs,
    );
    const modelCount = countAvailableModels(modelListResponse);
    const defaultModelAvailable = modelListContains(modelListResponse, model);
    // Custom model IDs are validated by the real read-only turn, not the OpenAI catalog.
    if (!defaultModelAvailable && options.apiBaseUrl === undefined) {
      throw new CodexAppServerSmokeError(
        "model_unavailable",
        "Codex app-server model/list does not include the configured default model.",
      );
    }

    const threadStartResponse = await client.request(
      "thread/start",
      {
        cwd: repoRoot,
        model,
        modelProvider,
        approvalPolicy: "never",
        sandbox: "read-only",
        ephemeral: true,
        experimentalRawEvents: false,
        persistExtendedHistory: false,
      },
      requestTimeoutMs,
    );
    const threadId = readThreadId(threadStartResponse);
    if (threadId === null) {
      throw new CodexAppServerSmokeError(
        "thread_start_failed",
        "Codex app-server did not return a thread id.",
      );
    }

    await client.request(
      "turn/start",
      {
        threadId,
        input: [
          {
            type: "text",
            text: renderNoWriteSmokePrompt(),
            text_elements: [],
          },
        ],
        cwd: repoRoot,
        approvalPolicy: "never",
        sandboxPolicy: createReadOnlySandboxPolicy(),
        model,
        modelProvider,
        outputSchema: CODEX_APP_SERVER_READ_ONLY_SMOKE_OUTPUT_SCHEMA,
      },
      requestTimeoutMs,
    );

    const serverRequestPromise = client.waitForServerRequest(turnTimeoutMs).then((request) => {
      throw new CodexAppServerSmokeError(
        "unexpected_server_request",
        `Codex app-server requested interactive handling: ${request.method}`,
      );
    });
    const turnCompletedPromise = client.waitForNotification(
      (notification) => notification.method === "turn/completed",
      turnTimeoutMs,
    );

    const turnCompleted = await Promise.race([turnCompletedPromise, serverRequestPromise]);
    const turnStatus = readTurnStatus(turnCompleted.params);
    if (turnStatus !== "completed") {
      throw new CodexAppServerSmokeError(
        "turn_failed",
        `Codex app-server turn did not complete successfully: ${turnStatus ?? "unknown"}`,
      );
    }

    await client.waitForOutputSettle({ quietMs: 25, maxWaitMs: 250 });

    const agentText = client.notifications
      .map((notification) => extractAgentText(notification))
      .join("");
    if (!agentText.includes(SMOKE_SENTINEL)) {
      throw new CodexAppServerSmokeError(
        "sentinel_missing",
        "Codex app-server completed but did not return the README sentinel.",
      );
    }

    const gitStatus = readGitStatus(repoRoot);
    if (gitStatus !== "") {
      throw new CodexAppServerSmokeError(
        "write_detected",
        "Codex app-server no-write smoke changed the temporary repository.",
      );
    }

    const sensitiveValues = [options.apiKey, transport.apiKey, tempRoot, codexHome, repoRoot];
    const rawOutput = `${client.rawStdout}\n${client.stderr}`;
    if (
      options.strictLeakCheck === true &&
      containsKnownSecret(rawOutput, [options.apiKey, transport.apiKey])
    ) {
      throw new CodexAppServerSmokeError(
        "secret_leak_detected",
        "Codex app-server output contained the provider API key.",
      );
    }

    const stderrExcerpt = redactWithKnownValues(client.stderr, sensitiveValues).slice(0, 500);
    smokeResult = {
      status: "passed",
      model,
      account_type: "apiKey",
      model_count: modelCount,
      default_model_available: defaultModelAvailable,
      turn_status: "completed",
      notification_count: client.notifications.length,
      agent_message_event_count: client.notifications.filter(
        (notification) =>
          notification.method === "item/agentMessage/delta" ||
          notification.method === "item/completed",
      ).length,
      server_request_methods: client.serverRequests.map(extractNotificationMethod),
      git_status_clean: true,
      stderr_had_output: client.stderr.length > 0,
      stderr_excerpt: stderrExcerpt,
    };
  } catch (error) {
    if (error instanceof CodexAppServerSmokeError) {
      primaryError = error;
    } else if (error instanceof CodexAppServerProtocolError) {
      primaryError = new CodexAppServerSmokeError(
        "app_server_protocol_error",
        redactWithKnownValues(error.message, [
          options.apiKey,
          transport.apiKey,
          tempRoot,
          codexHome,
          repoRoot,
        ]),
      );
    } else {
      const message = error instanceof Error ? error.message : String(error);
      primaryError = new CodexAppServerSmokeError(
        "app_server_protocol_error",
        redactWithKnownValues(message, [
          options.apiKey,
          transport.apiKey,
          tempRoot,
          codexHome,
          repoRoot,
        ]),
      );
    }
  } finally {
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
    throw new CodexAppServerSmokeError(
      "process_lifecycle_failed",
      lifecycleError instanceof CodexAppServerLifecycleError
        ? lifecycleError.message
        : "Codex app-server process lifecycle did not close cleanly.",
    );
  }
  return smokeResult;
}
