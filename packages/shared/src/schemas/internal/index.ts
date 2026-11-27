import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { Static } from "@sinclair/typebox";

import { ACCOUNT_AVATAR_COLORS } from "../../domain/index.js";
import {
  IsoDateTimeStringSchema,
  RelayAccountRefSchema,
  RelayClientSessionIdSchema,
  RelayPlatformSessionRefSchema,
  RelayProjectRefSchema,
} from "../domain/index.js";

export const CommandIdempotencyStatusSchema = Type.Union([
  Type.Literal("in_progress"),
  Type.Literal("completed"),
  Type.Literal("failed"),
]);

export const InterruptedCommandDispositionSchema = Type.Object(
  {
    kind: Type.Literal("interrupted"),
    retry_with_new_command_id: Type.Boolean(),
  },
  { additionalProperties: false },
);

export const AccountAvatarColorSchema = Type.Union(
  ACCOUNT_AVATAR_COLORS.map((color) => Type.Literal(color)),
);

export const AccountAvatarProjectionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("initials"),
      initials: Type.String({ minLength: 1 }),
      color: AccountAvatarColorSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("image"),
      image_url: Type.String({ minLength: 1 }),
      initials: Type.String({ minLength: 1 }),
      color: AccountAvatarColorSchema,
    },
    { additionalProperties: false },
  ),
]);

export const RelaySessionContextSchema = Type.Object(
  {
    account_ref: RelayAccountRefSchema,
    display_name: Type.String({ minLength: 1 }),
    avatar: AccountAvatarProjectionSchema,
    membership: Type.Object(
      {
        label: Type.Union([Type.Literal("owner"), Type.Literal("member")]),
        relay_project_ref: RelayProjectRefSchema,
        joined_at: IsoDateTimeStringSchema,
      },
      { additionalProperties: false },
    ),
    client_session_id: RelayClientSessionIdSchema,
    client_session_created_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const FeishuPlatformSessionContextSchema = Type.Object(
  {
    platform_session_ref: RelayPlatformSessionRefSchema,
    account_ref: RelayAccountRefSchema,
    display_name: Type.String({ minLength: 1 }),
    avatar: AccountAvatarProjectionSchema,
    membership: Type.Object(
      {
        label: Type.Union([Type.Literal("owner"), Type.Literal("member")]),
        relay_project_ref: RelayProjectRefSchema,
        joined_at: IsoDateTimeStringSchema,
      },
      { additionalProperties: false },
    ),
    binding_ref: Type.String({ minLength: 1, maxLength: 512 }),
    installation_ref: Type.String({ minLength: 1, maxLength: 512 }),
    external_subject_ref: Type.String({ minLength: 1, maxLength: 512 }),
    platform_session_created_at: IsoDateTimeStringSchema,
    platform_session_expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export type CommandIdempotencyStatus = Static<typeof CommandIdempotencyStatusSchema>;
export type InterruptedCommandDisposition = Static<typeof InterruptedCommandDispositionSchema>;
export type AccountAvatarColor = Static<typeof AccountAvatarColorSchema>;
export type AccountAvatarProjection = Static<typeof AccountAvatarProjectionSchema>;
export type RelaySessionContext = Static<typeof RelaySessionContextSchema>;
export type FeishuPlatformSessionContext = Static<typeof FeishuPlatformSessionContextSchema>;

export function isRelaySessionContext(value: unknown): value is RelaySessionContext {
  return Value.Check(RelaySessionContextSchema, value);
}

export function parseRelaySessionContext(value: unknown): RelaySessionContext | null {
  return isRelaySessionContext(value) ? value : null;
}

export function isFeishuPlatformSessionContext(
  value: unknown,
): value is FeishuPlatformSessionContext {
  return Value.Check(FeishuPlatformSessionContextSchema, value);
}

export function parseFeishuPlatformSessionContext(
  value: unknown,
): FeishuPlatformSessionContext | null {
  return isFeishuPlatformSessionContext(value) ? value : null;
}

export * from "./platform-integration.js";
export * from "./feishu-user-credentials.js";
export * from "./feishu-documents.js";
export * from "./external-references.js";
export * from "./platform-clarification-content.js";
export * from "./platform-clarification.js";
export * from "./feishu-connections.js";
export * from "./managed-models.js";
export * from "./project-authority.js";
export * from "./creation-validation.js";
export * from "./managed-runtime.js";
export * from "./managed-account.js";
export * from "./collaboration-lifecycle.js";
export {
  COLLABORATION_LIFECYCLE_TUNNEL_PATH,
  CollaborationLifecycleCommandSchema,
  CollaborationLifecycleResponseSchema,
  type CollaborationLifecycleCommand,
  type CollaborationLifecycleResponse,
} from "./collaboration-lifecycle.js";

export * from "./credit-operations.js";
export * from "./payments.js";
export * from "./result-downloads.js";
export * from "./runtime-diagnostics.js";
export * from "./project-notifications.js";
