export const SMOKE_SENTINEL = "TUTTI_SMOKE_SENTINEL_20260519";
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
export const DEFAULT_TURN_TIMEOUT_MS = 180_000;
export const CODEX_APP_SERVER_READ_ONLY_SMOKE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sentinel"],
  properties: {
    sentinel: { type: "string" },
  },
} as const;

export type CodexAppServerSmokeProviderInput = {
  apiKey: string;
  apiBaseUrl?: string;
  defaultModel?: string;
};

export type CodexAppServerSmokeInputSource = "env";

export type ResolvedCodexAppServerSmokeProviderInput = CodexAppServerSmokeProviderInput & {
  source: CodexAppServerSmokeInputSource;
};

export type CodexAppServerNoWriteSmokeOptions = CodexAppServerSmokeProviderInput & {
  codexCommand?: string;
  keepTemp?: boolean;
  strictLeakCheck?: boolean;
  requestTimeoutMs?: number;
  turnTimeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
  onLifecycleIncident?: (incident: CodexAppServerLifecycleIncident) => void;
};

export type CodexAppServerNoWriteSmokeResult = {
  status: "passed";
  model: string;
  account_type: "apiKey";
  model_count: number;
  default_model_available: boolean;
  turn_status: "completed";
  notification_count: number;
  agent_message_event_count: number;
  server_request_methods: string[];
  git_status_clean: true;
  stderr_had_output: boolean;
  stderr_excerpt: string;
};

export class CodexAppServerSmokeError extends Error {
  constructor(
    public readonly code:
      | "missing_provider_credential"
      | "credential_unavailable"
      | "app_server_protocol_error"
      | "auth_failed"
      | "model_unavailable"
      | "thread_start_failed"
      | "turn_failed"
      | "unexpected_server_request"
      | "sentinel_missing"
      | "write_detected"
      | "secret_leak_detected"
      | "process_lifecycle_failed",
    message: string,
  ) {
    super(message);
    this.name = "CodexAppServerSmokeError";
  }
}
import type { CodexAppServerLifecycleIncident } from "./invocation-lifecycle.js";
