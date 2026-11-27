import { Type, type Static } from "@sinclair/typebox";
import { IsoDateTimeStringSchema } from "../domain/index.js";
import { PlatformInstallationLocatorSchema } from "./platform-integration.js";
export const FeishuLifecycleEventSchema = Type.Object(
  {
    installation: PlatformInstallationLocatorSchema,
    event_ref: Type.String({ minLength: 1, maxLength: 256, pattern: "^[A-Za-z0-9_-]+$" }),
    conversation_ref: Type.String({ minLength: 4, maxLength: 132, pattern: "^oc_[A-Za-z0-9_-]+$" }),
    kind: Type.Union([
      Type.Literal("members_left"),
      Type.Literal("bot_removed"),
      Type.Literal("group_dissolved"),
    ]),
    subjects: Type.Array(Type.String({ pattern: "^open_id:ou_[A-Za-z0-9_-]+$", maxLength: 512 }), {
      maxItems: 2000,
      uniqueItems: true,
    }),
    occurred_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export type FeishuLifecycleEvent = Static<typeof FeishuLifecycleEventSchema>;

const LifecycleVersionSchema = Type.Integer({ minimum: 1 });
const LifecycleRefSchema = Type.String({
  minLength: 1,
  maxLength: 256,
  pattern: "^[A-Za-z0-9_-]+$",
});
const LifecycleStateSchema = Type.Union([Type.Literal("active"), Type.Literal("disabled")]);
export const COLLABORATION_LIFECYCLE_TUNNEL_PATH = "/internal/integration/collaboration-lifecycle";
export const CollaborationLifecycleCommandSchema = Type.Object(
  {
    protocol_version: Type.Literal(1),
    operation_ref: LifecycleRefSchema,
    binding_ref: LifecycleRefSchema,
    lifecycle_version: LifecycleVersionSchema,
    action: Type.Literal("sync"),
    connection_state: LifecycleStateSchema,
    valid_until: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export const CollaborationLifecycleResponseSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("applied"), Type.Literal("stale"), Type.Literal("unsupported")]),
    lifecycle_version: Type.Integer({ minimum: 0 }),
    connection_state: LifecycleStateSchema,
    tasks_paused: Type.Boolean(),
    pending_tasks: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);
export type CollaborationLifecycleCommand = Static<typeof CollaborationLifecycleCommandSchema>;
export type CollaborationLifecycleResponse = Static<typeof CollaborationLifecycleResponseSchema>;
