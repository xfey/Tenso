import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { REDACTION_LABELS, redactText } from "@tutti/shared/utils";

import { renderPromptTemplate } from "../../../prompt-templates/index.js";
import type {
  CodexAppServerJsonRpcNotification,
  CodexAppServerJsonRpcServerRequest,
} from "./json-rpc.js";
import { SMOKE_SENTINEL } from "./smoke-types.js";

export function renderNoWriteSmokePrompt(): string {
  return renderPromptTemplate({
    templateKey: "codex.no_write_smoke",
    variables: {
      smoke_sentinel: SMOKE_SENTINEL,
    },
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isApiKeyAccount(value: unknown): value is { type: "apiKey" } {
  return isRecord(value) && value.type === "apiKey";
}

export function readAccountType(value: unknown): "apiKey" | null {
  if (!isRecord(value) || !isRecord(value.account)) {
    return null;
  }

  return value.account.type === "apiKey" ? "apiKey" : null;
}

export function readThreadId(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.thread) || typeof value.thread.id !== "string") {
    return null;
  }

  return value.thread.id;
}

export function readTurnStatus(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.turn) || typeof value.turn.status !== "string") {
    return null;
  }

  return value.turn.status;
}

export function extractNotificationMethod(value: CodexAppServerJsonRpcServerRequest): string {
  return value.method;
}

export function extractAgentText(notification: CodexAppServerJsonRpcNotification): string {
  if (!isRecord(notification.params)) {
    return "";
  }

  if (
    notification.method === "item/agentMessage/delta" &&
    typeof notification.params.delta === "string"
  ) {
    return notification.params.delta;
  }

  if (
    notification.method === "item/completed" &&
    isRecord(notification.params.item) &&
    notification.params.item.type === "agentMessage" &&
    typeof notification.params.item.text === "string"
  ) {
    return notification.params.item.text;
  }

  return "";
}

export function redactWithKnownValues(value: string, sensitiveValues: readonly string[]): string {
  let redacted = redactText(value);
  const orderedSensitiveValues = [...sensitiveValues]
    .filter((sensitiveValue) => sensitiveValue !== "")
    .sort((left, right) => right.length - left.length);

  for (const sensitiveValue of orderedSensitiveValues) {
    redacted = redacted
      .split(sensitiveValue)
      .join(isAbsolute(sensitiveValue) ? REDACTION_LABELS.localPath : "[REDACTED]");
  }
  return redacted;
}

export function containsKnownSecret(value: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => secret !== "" && value.includes(secret));
}

export function createSmokeRepo(root: string): string {
  const repoRoot = join(root, "repo");
  mkdirSync(repoRoot, { recursive: true, mode: 0o700 });
  writeFileSync(join(repoRoot, "README.md"), `${SMOKE_SENTINEL}\n`, { mode: 0o600 });

  execFileSync("git", ["init"], { cwd: repoRoot, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "tutti-smoke@example.invalid"], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "Tutti Smoke"], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  execFileSync("git", ["add", "README.md"], { cwd: repoRoot, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "smoke baseline"], { cwd: repoRoot, stdio: "ignore" });

  return repoRoot;
}

export function readGitStatus(repoRoot: string): string {
  return execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
}

export function createCodexSpawnEnv(
  codexHome: string,
  baseEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    CODEX_HOME: codexHome,
  };

  if (baseEnv.PATH !== undefined) {
    env.PATH = baseEnv.PATH;
  }
  if (baseEnv.HOME !== undefined) {
    env.HOME = baseEnv.HOME;
  }

  return env;
}

export function countAvailableModels(modelListResponse: unknown): number {
  if (!isRecord(modelListResponse) || !Array.isArray(modelListResponse.data)) {
    return 0;
  }

  return modelListResponse.data.length;
}

export function modelListContains(modelListResponse: unknown, model: string): boolean {
  if (!isRecord(modelListResponse) || !Array.isArray(modelListResponse.data)) {
    return false;
  }

  return modelListResponse.data.some((item) => {
    if (!isRecord(item)) {
      return false;
    }

    return item.id === model || item.name === model;
  });
}
