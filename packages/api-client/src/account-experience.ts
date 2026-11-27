import type { AccountNotifications } from "@tutti/shared/schemas/api";
import type { CreditHistory, CreditHistoryQuery } from "@tutti/shared/schemas/api";
import type {
  AccountProfile,
  AccountProfileChange,
  AccountInvitations,
  AccountInvitationChange,
  AccountInvitationResult,
} from "@tutti/shared/schemas/api";
import { requestJson, type ApiClientTransport } from "./http.js";
import { createCommandEnvelope, type CreateCommandEnvelopeOptions } from "./commands.js";
import type { GetMeResponse } from "./types.js";
import { Value } from "@sinclair/typebox/value";
import type { TSchema } from "@sinclair/typebox";
import { AccountProfileSchema, AccountInvitationsSchema, AccountInvitationResultSchema, AccountNotificationsSchema, CreditHistorySchema } from "@tutti/shared/schemas/api";
function checked<T>(request:Promise<T>,schema:TSchema):Promise<T>{
  return request.then(value=>{if(!Value.Check(schema,value))throw new Error("Account response is unavailable.");return value;});
}
export function readAccountProfile(transport: ApiClientTransport, signal?: AbortSignal) {
  return checked(requestJson<AccountProfile>(transport, "/api/v1/me/profile", signal ? { signal } : {}),AccountProfileSchema);
}
export function changeAccountProfile(
  transport: ApiClientTransport,
  payload: AccountProfileChange,
  command?: CreateCommandEnvelopeOptions,
) {
  return checked(requestJson<AccountProfile>(transport, "/api/v1/me/profile", {
    method: "PATCH",
    body: createCommandEnvelope(payload, command),
  }),AccountProfileSchema);
}
export function readAccountInvitations(transport: ApiClientTransport, signal?: AbortSignal) {
  return checked(requestJson<AccountInvitations>(
    transport,
    "/api/v1/me/invitations",
    signal ? { signal } : {},
  ),AccountInvitationsSchema);
}
export function changeAccountInvitation(
  transport: ApiClientTransport,
  payload: AccountInvitationChange,
  command?: CreateCommandEnvelopeOptions,
) {
  return checked(requestJson<AccountInvitationResult>(transport, "/api/v1/me/invitations", {
    method: "POST",
    body: createCommandEnvelope(payload, command),
  }),AccountInvitationResultSchema);
}
export function renewAccountSession(transport: ApiClientTransport) {
  return requestJson<GetMeResponse>(transport, "/api/v1/auth/session/renew", {
    method: "POST",
    body: {},
  });
}

export function readCreditHistory(
  transport: ApiClientTransport,
  query: CreditHistoryQuery,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) params.set(key, String(value));
  return checked(requestJson<CreditHistory>(
    transport,
    "/api/v1/account/credit-history?" + params.toString(),
    signal ? { signal } : {},
  ),CreditHistorySchema);
}

export function readAccountNotifications(transport: ApiClientTransport, signal?: AbortSignal) {
  return checked(requestJson<AccountNotifications>(
    transport,
    "/api/v1/me/notifications",
    signal ? { signal } : {},
  ),AccountNotificationsSchema);
}
