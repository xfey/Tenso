import { Value } from "@sinclair/typebox/value";
import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { ManagedAccountUsageSchema } from "@tutti/shared/schemas/api";
import {
  HostDelegationProjectionSchema,
  HostDelegationStatusBodySchema,
  NativeCreationProofSchema,
  NativeCreationStatusSchema,
  CreationValidationResultSchema,
  NativeRuntimeAuthorizationSchema,
  ConsoleProjectAuthoritySchema,
  ManagedCreationProjectionSchema,
  type ConsoleProjectAuthority,
  type HostDelegationStatusBody,
  type NativeCreationProof,
} from "@tutti/shared/schemas/internal";

export class NativeAuthorityTransportError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super(code);
    this.name = "NativeAuthorityTransportError";
  }
}
type Transport = { relayUrl: string; fetchImpl?: typeof fetch; signal?: AbortSignal };
const safeReasons = new Set([
  "console_setup_access_invalid",
  "managed_usage_unavailable",
  "project_already_registered",
  "project_authority_conflict",
  "command_replay_mismatch",
  "creation_limit_reached",
  "project_creation_pending",
  "installation_identity_conflict",
  "host_delegation_already_active",
  "host_delegation_revocation_pending",
  "account_session_required",
  "account_authority_inactive",
  "project_owner_required",
  "creation_proof_invalid",
  "creation_authority_revoked",
  "creation_authority_expired",
  "creation_authority_conflict",
  "creation_policy_retired",
  "installation_proof_invalid",
  "host_delegation_invalid",
  "host_delegation_inactive",
  "trial_consent_inactive",
  "creation_validation_required",
  "creation_validation_unavailable",
  "creation_validation_busy",
  "creation_validation_invalid_response",
  "managed_trial_not_enabled",
  "managed_balance_exhausted",
]);

async function request<S extends TSchema>(
  options: Transport,
  path: string,
  body: unknown,
  schema: S,
  timeoutMs = 30_000,
): Promise<Static<S>> {
  try {
    const origin = new URL(options.relayUrl);
    if (
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash ||
      origin.pathname !== "/" ||
      !(
        origin.protocol === "https:" ||
        (origin.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(origin.hostname))
      )
    )
      throw new NativeAuthorityTransportError("managed_relay_origin_invalid");
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await (options.fetchImpl ?? fetch)(new URL(path, origin), {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]),
    });
    const id = response.headers.get("x-tutti-request-id");
    const requestId = id !== null && /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : undefined;
    const reader = response.body?.getReader();
    if (!reader)
      throw new NativeAuthorityTransportError(
        "managed_authority_invalid_response",
        response.status,
        requestId,
      );
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        if (!(part.value instanceof Uint8Array))
          throw new NativeAuthorityTransportError(
            "managed_authority_invalid_response",
            response.status,
            requestId,
          );
        size += part.value.byteLength;
        if (size > (path === "/host-control/v1/managed-authority/account-usage" ? 64 : 16) * 1024)
          throw new NativeAuthorityTransportError(
            "managed_authority_invalid_response",
            response.status,
            requestId,
          );
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new NativeAuthorityTransportError(
        "managed_authority_invalid_response",
        response.status,
        requestId,
      );
    }
    if (!response.ok) {
      const code = (raw as { error?: { code?: unknown } } | null)?.error?.code;
      throw new NativeAuthorityTransportError(
        typeof code === "string" && safeReasons.has(code) ? code : "managed_authority_unavailable",
        response.status,
        requestId,
      );
    }
    if (!Value.Check(schema, raw))
      throw new NativeAuthorityTransportError(
        "managed_authority_invalid_response",
        response.status,
        requestId,
      );
    return raw;
  } catch (error) {
    throw error instanceof NativeAuthorityTransportError
      ? error
      : new NativeAuthorityTransportError("managed_authority_unavailable");
  }
}

export async function prepareNativeConsoleAuthority(
  options: Transport & { body: ConsoleProjectAuthority },
) {
  if (!Value.Check(ConsoleProjectAuthoritySchema, options.body))
    throw new NativeAuthorityTransportError("managed_authority_invalid_request");
  const result = await request(
    options,
    "/host-control/v1/managed-authority/prepare",
    options.body,
    ManagedCreationProjectionSchema,
  );
  if (
    result.project_id !== options.body.preparation.project_id ||
    result.surface !== options.body.preparation.surface ||
    result.installation_ref !== options.body.preparation.installation_ref
  )
    throw new NativeAuthorityTransportError("managed_authority_invalid_response");
  return result;
}

const ConsoleUsageSchema = Type.Pick(ConsoleProjectAuthoritySchema, ["console_token"], {
  additionalProperties: false,
});
export async function readNativeConsoleAccountUsage(options: Transport & { consoleToken: string }) {
  const body = { console_token: options.consoleToken };
  if (!Value.Check(ConsoleUsageSchema, body))
    throw new NativeAuthorityTransportError("managed_authority_invalid_request");
  return request(
    options,
    "/host-control/v1/managed-authority/account-usage",
    body,
    ManagedAccountUsageSchema,
    135_000,
  );
}

export async function validateNativeCreationAuthority(
  options: Transport & { body: NativeCreationProof },
) {
  if (!Value.Check(NativeCreationProofSchema, options.body))
    throw new NativeAuthorityTransportError("managed_authority_invalid_request");
  const result = await request(
    options,
    "/host-control/v1/managed-authority/validate",
    options.body,
    CreationValidationResultSchema,
    165_000,
  );
  if (
    result.project_id !== options.body.project_id ||
    result.installation_ref !== options.body.installation_ref
  )
    throw new NativeAuthorityTransportError("managed_authority_invalid_response");
  return result;
}

export async function readNativeCreationAuthority(
  options: Transport & { body: NativeCreationProof },
) {
  if (!Value.Check(NativeCreationProofSchema, options.body))
    throw new NativeAuthorityTransportError("managed_authority_invalid_request");
  const result = await request(
    options,
    "/host-control/v1/managed-authority/preparation",
    options.body,
    NativeCreationStatusSchema,
  );
  if (
    result.request_ref !== options.body.request_ref ||
    result.creation.project_id !== options.body.project_id ||
    result.creation.installation_ref !== options.body.installation_ref ||
    (result.creation.state === "activated") !== (result.authority !== undefined) ||
    (result.authority !== undefined &&
      (result.authority.installation_ref !== options.body.installation_ref ||
        result.authority.relay_project_ref !== result.creation.relay_project_ref))
  )
    throw new NativeAuthorityTransportError("managed_authority_invalid_response");
  return result;
}
export async function readNativeHostAuthority(
  options: Transport & { body: HostDelegationStatusBody },
) {
  if (!Value.Check(HostDelegationStatusBodySchema, options.body))
    throw new NativeAuthorityTransportError("managed_authority_invalid_request");
  const result = await request(
    options,
    "/host-control/v1/managed-authority/status",
    options.body,
    HostDelegationProjectionSchema,
  );
  if (
    result.delegation_ref !== options.body.delegation_ref ||
    result.relay_project_ref !== options.body.relay_project_ref ||
    result.installation_ref !== options.body.installation_ref
  )
    throw new NativeAuthorityTransportError("managed_authority_invalid_response");
  return result;
}

export async function authorizeNativeModelRuntime(
  options: Transport & { body: HostDelegationStatusBody },
) {
  if (!Value.Check(HostDelegationStatusBodySchema, options.body))
    throw new NativeAuthorityTransportError("managed_authority_invalid_request");
  const result = await request(
    options,
    "/host-control/v1/managed-authority/runtime",
    options.body,
    NativeRuntimeAuthorizationSchema,
  );
  if (result.delegation_ref !== options.body.delegation_ref)
    throw new NativeAuthorityTransportError("managed_authority_invalid_response");
  return result;
}
