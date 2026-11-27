import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";

import { DEFAULT_OPENAI_MODEL } from "./model-config.js";

const require = createRequire(import.meta.url);
const codexPackage = require("@openai/codex/package.json") as { version: string };

export const CODEX_APP_SERVER_VERSION = codexPackage.version;

export const CODEX_APP_SERVER_ENTRYPOINT = join(
  dirname(require.resolve("@openai/codex/package.json")),
  "bin",
  "codex.js",
);
export const CODEX_APP_SERVER_COMMAND = process.execPath;
export const CODEX_APP_SERVER_LISTEN_URL = "stdio://" as const;
export const CODEX_APP_SERVER_CLIENT_NAME = "tutti_host" as const;
export const CODEX_APP_SERVER_CLIENT_TITLE = "Tenso Host" as const;

export type CodexAppServerSandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type CodexAppServerApprovalPolicy = "never" | "on-request" | "untrusted";

export type CodexAppServerConfigOverride = {
  key: string;
  value: string;
};

export type CodexAppServerProcessPlan = {
  command: string;
  args: string[];
  env: Record<string, string>;
  transport: {
    kind: "stdio";
    listen_url: typeof CODEX_APP_SERVER_LISTEN_URL;
  };
};

export type CodexAppServerRequestPlan<TMethod extends string, TParams> = {
  method: TMethod;
  params: TParams;
};

export type CodexAppServerNotificationPlan<TMethod extends string> = {
  method: TMethod;
};

export type CodexAppServerInitializeRequestParams = {
  clientInfo: {
    name: typeof CODEX_APP_SERVER_CLIENT_NAME;
    title: typeof CODEX_APP_SERVER_CLIENT_TITLE;
    version: string;
  };
  capabilities: {
    experimentalApi: false;
  };
};

export type CodexAppServerThreadStartParams = {
  cwd: string;
  model: string;
  approvalPolicy: CodexAppServerApprovalPolicy;
  sandbox: CodexAppServerSandboxMode;
  ephemeral: true;
  experimentalRawEvents: false;
  persistExtendedHistory: false;
};

export type CodexAppServerSandboxPolicy =
  | { type: "dangerFullAccess" }
  | {
      type: "readOnly";
      networkAccess: boolean;
    }
  | {
      type: "workspaceWrite";
      writableRoots: string[];
      networkAccess: boolean;
      excludeTmpdirEnvVar: boolean;
      excludeSlashTmp: boolean;
    };

export type CodexAppServerTextInput = {
  type: "text";
  text: string;
  text_elements: [];
};

export type CodexAppServerTurnStartTemplateParams = {
  input: [CodexAppServerTextInput];
  cwd: string;
  model: string;
  approvalPolicy: CodexAppServerApprovalPolicy;
  sandboxPolicy: CodexAppServerSandboxPolicy;
  outputSchema: unknown;
};

export type CodexAppServerTurnStartTemplatePlan = {
  method: "turn/start";
  paramsWithoutThreadId: CodexAppServerTurnStartTemplateParams;
  threadIdSource: "thread/start.response.thread.id";
};

export type BuildCodexAppServerProcessPlanOptions = {
  codexHome: string;
  codexCommand?: string;
  configOverrides?: readonly CodexAppServerConfigOverride[];
};

export type CodexCliProcessPlan = {
  command: string;
  args: string[];
};

export type CodexAppServerNoWriteSmokePlan = {
  process: CodexAppServerProcessPlan;
  initialize: CodexAppServerRequestPlan<"initialize", CodexAppServerInitializeRequestParams>;
  initialized: CodexAppServerNotificationPlan<"initialized">;
  threadStart: CodexAppServerRequestPlan<"thread/start", CodexAppServerThreadStartParams>;
  turnStart: CodexAppServerTurnStartTemplatePlan;
};

export type CodexNoWriteSmokePlanOptions = {
  workingDirectory: string;
  codexHome: string;
  prompt: string;
  model?: string;
  clientVersion?: string;
  networkAccess?: boolean;
  configOverrides?: readonly CodexAppServerConfigOverride[];
};

export const CODEX_NO_WRITE_SMOKE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ok", "summary"],
  properties: {
    ok: { type: "boolean" },
    summary: { type: "string" },
  },
} as const;

function assertAbsolutePath(value: string, field: string): void {
  if (!isAbsolute(value)) {
    throw new Error(`${field} must be an absolute path`);
  }
}

function assertNonEmpty(value: string, field: string): void {
  if (value.trim() === "") {
    throw new Error(`${field} must be non-empty`);
  }
}

function pushConfigOverrides(
  args: string[],
  overrides: readonly CodexAppServerConfigOverride[],
): void {
  for (const override of overrides) {
    assertNonEmpty(override.key, "config override key");
    args.push("--config", `${override.key}=${override.value}`);
  }
}

export function createCodexAppServerProcessEnv(options: {
  codexHome: string;
}): Record<string, string> {
  assertAbsolutePath(options.codexHome, "codexHome");

  return {
    CODEX_HOME: options.codexHome,
  };
}

export function buildCodexCliProcessPlan(options: {
  args: readonly string[];
  codexCommand?: string;
}): CodexCliProcessPlan {
  if (options.codexCommand !== undefined) {
    assertNonEmpty(options.codexCommand, "codexCommand");
    return {
      command: options.codexCommand,
      args: [...options.args],
    };
  }

  return {
    command: CODEX_APP_SERVER_COMMAND,
    args: [CODEX_APP_SERVER_ENTRYPOINT, ...options.args],
  };
}

export function buildCodexAppServerProcessPlan(
  options: BuildCodexAppServerProcessPlanOptions,
): CodexAppServerProcessPlan {
  const codexArgs = ["app-server", "--listen", CODEX_APP_SERVER_LISTEN_URL];
  pushConfigOverrides(codexArgs, options.configOverrides ?? []);
  const processPlan = buildCodexCliProcessPlan({
    args: codexArgs,
    ...(options.codexCommand === undefined ? {} : { codexCommand: options.codexCommand }),
  });

  return {
    ...processPlan,
    env: createCodexAppServerProcessEnv({ codexHome: options.codexHome }),
    transport: {
      kind: "stdio",
      listen_url: CODEX_APP_SERVER_LISTEN_URL,
    },
  };
}

export function createCodexAppServerNoWriteSmokePlan(
  options: CodexNoWriteSmokePlanOptions,
): CodexAppServerNoWriteSmokePlan {
  assertAbsolutePath(options.workingDirectory, "workingDirectory");
  assertNonEmpty(options.prompt, "prompt");

  const model = options.model ?? DEFAULT_OPENAI_MODEL;
  const networkAccess = options.networkAccess ?? true;
  const processOptions: BuildCodexAppServerProcessPlanOptions = {
    codexHome: options.codexHome,
  };
  if (options.configOverrides !== undefined) {
    processOptions.configOverrides = options.configOverrides;
  }

  return {
    process: buildCodexAppServerProcessPlan(processOptions),
    initialize: {
      method: "initialize",
      params: {
        clientInfo: {
          name: CODEX_APP_SERVER_CLIENT_NAME,
          title: CODEX_APP_SERVER_CLIENT_TITLE,
          version: options.clientVersion ?? "0.0.0",
        },
        capabilities: {
          experimentalApi: false,
        },
      },
    },
    initialized: {
      method: "initialized",
    },
    threadStart: {
      method: "thread/start",
      params: {
        cwd: options.workingDirectory,
        model,
        approvalPolicy: "never",
        sandbox: "read-only",
        ephemeral: true,
        experimentalRawEvents: false,
        persistExtendedHistory: false,
      },
    },
    turnStart: {
      method: "turn/start",
      threadIdSource: "thread/start.response.thread.id",
      paramsWithoutThreadId: {
        input: [
          {
            type: "text",
            text: options.prompt,
            text_elements: [],
          },
        ],
        cwd: options.workingDirectory,
        model,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "readOnly",
          networkAccess,
        },
        outputSchema: CODEX_NO_WRITE_SMOKE_OUTPUT_SCHEMA,
      },
    },
  };
}

export class CodexAppServerJsonlParseError extends Error {
  constructor(public readonly lineNumber: number) {
    super(`Failed to parse Codex app-server JSONL message at line ${lineNumber}`);
    this.name = "CodexAppServerJsonlParseError";
  }
}

export function parseCodexAppServerJsonlMessages(stdout: string): unknown[] {
  const messages: unknown[] = [];
  const lines = stdout.split(/\r?\n/u);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim();
    if (line === undefined || line === "") {
      continue;
    }

    try {
      messages.push(JSON.parse(line) as unknown);
    } catch {
      throw new CodexAppServerJsonlParseError(index + 1);
    }
  }

  return messages;
}
