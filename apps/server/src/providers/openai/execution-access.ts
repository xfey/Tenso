// Execution identity is deliberately separate from persisted BYOK configuration.
// Managed credentials are acquired per bounded invocation, never captured for an
// entire multi-turn Run or stored as a synthetic BYOK credential reference.
export const DEFAULT_PROCEDURE_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS = 60 * 60 * 1000;

export type OpenAiExecutionConfig = {
  default_model: string;
  api_base_url?: string;
  organization_id?: string;
  openai_project_id?: string;
};

export type OpenAiCredentialLease = <T>(
  maximumDurationMs: number,
  invoke: (apiKey: string) => Promise<T>,
) => Promise<T>;

export type OpenAiCredentialAccess =
  | { apiKey: string; credentialLease?: never }
  | { apiKey?: never; credentialLease: OpenAiCredentialLease };

export function openAiCredentialAccess(access: OpenAiCredentialAccess): OpenAiCredentialAccess {
  return access.credentialLease === undefined
    ? { apiKey: access.apiKey }
    : { credentialLease: access.credentialLease };
}

// A bounded allowance for login/discovery/archive in addition to the business turn.
// The adapter also installs a wall-clock deadline that closes the process tree.
export function managedInvocationBudget(turnTimeoutMs: number): number {
  if (
    !Number.isSafeInteger(turnTimeoutMs) ||
    turnTimeoutMs < 1 ||
    turnTimeoutMs > DEFAULT_CODEX_TASK_TURN_TIMEOUT_MS
  )
    throw new Error("managed_invocation_timeout_invalid");
  return turnTimeoutMs + 120_000;
}
