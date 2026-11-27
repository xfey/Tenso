import { AccountAvatarProjectionSchema } from "./account-experience.js";
import { Type, type Static } from "@sinclair/typebox";
import { RelayAccountRefSchema, RelayProjectRefSchema } from "../domain/index.js";

export const ProjectMemberAccessStateSchema = Type.Union([
  Type.Literal("active"),
  Type.Literal("left"),
  Type.Literal("removed"),
]);
const MemberSchema = Type.Object(
  {
    account_ref: RelayAccountRefSchema,
    display_name: Type.String(),
    avatar: Type.Optional(AccountAvatarProjectionSchema),
    role: Type.Union([Type.Literal("owner"), Type.Literal("member")]),
    state: ProjectMemberAccessStateSchema,
    version: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export const ProjectAccessSchema = Type.Object(
  {
    relay_project_ref: RelayProjectRefSchema,
    display_name: Type.String(),
    surface: Type.Union([Type.Literal("standalone"), Type.Literal("feishu")]),
    self: MemberSchema,
    members: Type.Array(MemberSchema),
    removed_members: Type.Array(MemberSchema),
  },
  { additionalProperties: false },
);
export const ProjectAccessChangeSchema = Type.Object(
  {
    action: Type.Union([
      Type.Literal("leave"),
      Type.Literal("remove"),
      Type.Literal("allow_rejoin"),
    ]),
    account_ref: RelayAccountRefSchema,
    expected_version: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export const ProjectAccessChangeDispositionSchema = Type.Object(
  {
    kind: Type.Literal("updated"),
    state: ProjectMemberAccessStateSchema,
    version: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type ProjectAccess = Static<typeof ProjectAccessSchema>;
export type ProjectAccessChange = Static<typeof ProjectAccessChangeSchema>;
export type ProjectAccessChangeDisposition = Static<typeof ProjectAccessChangeDispositionSchema>;
