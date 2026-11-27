import type {
  ManagedCreationProjection,
  PrepareProjectAuthority,
  RevokeProjectAuthority,
} from "@tutti/shared/schemas/internal";
import type { ManagedAccountOverview, ManagedAccountUsage } from "@tutti/shared/schemas/api";
import { requestJson, type ApiClientTransport } from "./http.js";
export type { ManagedAccountOverview, ManagedAccountUsage } from "@tutti/shared/schemas/api";

export function readManagedAccount(
  transport: ApiClientTransport,
  signal?: AbortSignal,
): Promise<ManagedAccountOverview> {
  return requestJson(transport, "/api/v1/account/managed-access", {
    ...(signal === undefined ? {} : { signal }),
  });
}
export function readManagedAccountUsage(
  transport: ApiClientTransport,
  signal?: AbortSignal,
): Promise<ManagedAccountUsage> {
  return requestJson(transport, "/api/v1/account/managed-usage", {
    ...(signal === undefined ? {} : { signal }),
  });
}
export function revokeManagedProject(
  transport: ApiClientTransport,
  body: RevokeProjectAuthority,
): Promise<{ state: "revoked"; downstream_keys: "not_reconciled" }> {
  return requestJson(transport, "/api/v1/managed-projects/revoke", { method: "POST", body });
}
export function revokeAccountBrowserSession(
  transport: ApiClientTransport,
  sessionRef: string,
): Promise<{ state: "revoked" }> {
  return requestJson(transport, "/api/v1/account/revoke-session", {
    method: "POST",
    body: { session_ref: sessionRef },
  });
}

export type ManagedProjectDraft = {
  request_ref: string;
  project_id: string;
  workspace_path: string;
  display_name: string;
  description?: string;
  surface: "standalone" | "feishu";
  existing_project_id?: string;
  state:
    | "awaiting_authorization"
    | "prepared"
    | "validated"
    | "validation_unknown"
    | "validation_failed"
    | "registered";
  expires_at: string;
};
export type ManagedProjectPreparation = {
  draft: ManagedProjectDraft;
  relay_origin: string;
  preparation: PrepareProjectAuthority;
};
export type ManagedProjectDraftInput = Pick<
  ManagedProjectDraft,
  | "request_ref"
  | "workspace_path"
  | "display_name"
  | "description"
  | "surface"
  | "existing_project_id"
>;

// Browser-origin account APIs. Only hashes/metadata cross this boundary; neither
// native installation proofs nor runtime model credentials are browser material.
export function authorizeManagedProject(
  transport: ApiClientTransport,
  preparation: PrepareProjectAuthority,
  signal?: AbortSignal,
): Promise<ManagedCreationProjection> {
  return requestJson(transport, "/api/v1/managed-projects/prepare", {
    method: "POST",
    body: preparation,
    ...(signal === undefined ? {} : { signal }),
  });
}

export function readManagedProjectAuthorization(
  transport: ApiClientTransport,
  requestRef: string,
  signal?: AbortSignal,
): Promise<ManagedCreationProjection> {
  return requestJson(transport, "/api/v1/managed-projects/preparation-status", {
    method: "POST",
    body: { request_ref: requestRef },
    ...(signal === undefined ? {} : { signal }),
  });
}
