import { Value } from "@sinclair/typebox/value";
import type { TSchema, Static } from "@sinclair/typebox";
import {
  ManagedSessionResultSchema,
  ManagedCredentialIssueResultSchema,
  ManagedCredentialRevokeResultSchema,
  ManagedRuntimeCredentialRefSchema,
} from "@tutti/shared/schemas/internal";
import { managedRelayOrigin } from "./state.js";
import { ManagedLocalStateError } from "./private-store.js";

export class ManagedControlError extends ManagedLocalStateError {
  constructor(
    code: string,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super(code);
  }
}
const reasons = new Set([
  "managed_trial_not_enabled",
  "managed_balance_exhausted",
  "credit_pricing_drift",
  "credit_pricing_version_conflict",
  "credit_route_mode_mismatch",
  "authority_invalid",
  "host_delegation_revoked",
  "delegated_installation_fixed",
  "session_not_found",
  "default_route_unavailable",
  "pinned_route_unavailable",
  "gateway_route_drift",
  "credential_request_mismatch",
  "credential_creation_unknown",
  "credential_policy_mismatch",
  "device_credential_exists",
  "credential_limit",
  "credential_revocation_unknown",
  "gateway_transport_unknown",
  "gateway_rate_limited",
  "gateway_rejected",
  "gateway_response_invalid",
  "control_queue_full",
]);

export class NativeModelControlClient {
  constructor(
    private readonly options: {
      authorize: () => Promise<{ authorization: string; control_origin: string }>;
      fetchImpl?: typeof fetch;
    },
  ) {}
  private async request<S extends TSchema>(
    path: string,
    body: unknown,
    schema: S,
  ): Promise<Static<S>> {
    const authority = await this.options.authorize();
    try {
      const origin = managedRelayOrigin(authority.control_origin);
      const response = await (this.options.fetchImpl ?? fetch)(new URL(path, origin), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(55_000),
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${authority.authorization}`,
        },
        body: JSON.stringify(body),
      });
      const header = response.headers.get("x-tutti-request-id");
      const requestId = header && /^[A-Za-z0-9_-]{1,100}$/.test(header) ? header : undefined;
      const reader = response.body?.getReader();
      if (!reader)
        throw new ManagedControlError(
          "managed_control_invalid_response",
          response.status,
          requestId,
        );
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const item = await reader.read();
          if (item.done) break;
          if (!(item.value instanceof Uint8Array))
            throw new ManagedControlError(
              "managed_control_invalid_response",
              response.status,
              requestId,
            );
          size += item.value.byteLength;
          if (size > 16 * 1024)
            throw new ManagedControlError(
              "managed_control_invalid_response",
              response.status,
              requestId,
            );
          chunks.push(item.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      let value: unknown;
      try {
        value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw new ManagedControlError(
          "managed_control_invalid_response",
          response.status,
          requestId,
        );
      }
      if (!response.ok) {
        const reason = (value as { error?: { code?: unknown } } | null)?.error?.code;
        throw new ManagedControlError(
          typeof reason === "string" && reasons.has(reason)
            ? reason
            : "managed_control_unavailable",
          response.status,
          requestId,
        );
      }
      if (!Value.Check(schema, value))
        throw new ManagedControlError(
          "managed_control_invalid_response",
          response.status,
          requestId,
        );
      return value;
    } catch (error) {
      if (error instanceof ManagedLocalStateError) throw error;
      throw new ManagedControlError("managed_control_unavailable");
    }
  }
  pin(sessionRef: string, routeRef?: string) {
    return this.request(
      "/v2/sessions",
      { session_ref: sessionRef, ...(routeRef === undefined ? {} : { route_ref: routeRef }) },
      ManagedSessionResultSchema,
    );
  }
  issue(sessionRef: string, requestRef: string) {
    return this.request(
      "/v2/credentials",
      { session_ref: sessionRef, request_ref: requestRef },
      ManagedCredentialIssueResultSchema,
    );
  }
  revoke(credentialRef: string) {
    if (!Value.Check(ManagedRuntimeCredentialRefSchema, credentialRef))
      throw new ManagedControlError("managed_control_invalid_request");
    return this.request(
      `/v2/credentials/${credentialRef}/revoke`,
      {},
      ManagedCredentialRevokeResultSchema,
    );
  }
}
