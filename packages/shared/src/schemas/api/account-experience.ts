import { Type, type Static } from "@sinclair/typebox";
import { ACCOUNT_AVATAR_COLORS } from "../../domain/index.js";
import { RelayProjectRefSchema, IsoDateTimeStringSchema } from "../domain/index.js";

const avatarFallback = {
  initials: Type.String({ minLength: 1 }),
  color: Type.Union(ACCOUNT_AVATAR_COLORS.map((v) => Type.Literal(v))),
};
export const AccountAvatarProjectionSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal("initials"), ...avatarFallback },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal("image"), image_url: Type.String({ minLength: 1 }), ...avatarFallback },
    { additionalProperties: false },
  ),
]);
export const AccountProfileSchema = Type.Object(
  {
    version: Type.Integer({ minimum: 0 }),
    display_name: Type.String(),
    avatar: AccountAvatarProjectionSchema,
    can_upload_avatar: Type.Boolean(),
    notifications_enabled: Type.Boolean(),
  },
  { additionalProperties: false },
);
const version = Type.Integer({ minimum: 0 });
export const AccountProfileChangeSchema = Type.Union([
  Type.Object(
    {
      action: Type.Literal("name"),
      expected_version: version,
      display_name: Type.String({ minLength: 1, maxLength: 160 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("avatar"),
      expected_version: version,
      image_base64: Type.String({
        minLength: 1,
        maxLength: 1400000,
        pattern: "^[A-Za-z0-9+/]+={0,2}$",
      }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("remove_avatar"), expected_version: version },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("notifications"), expected_version: version, enabled: Type.Boolean() },
    { additionalProperties: false },
  ),
]);
export const AccountInvitationRefSchema = Type.String({
  pattern: "^join_token_[0-9A-HJKMNP-TV-Z]{26}$",
});
export const AccountInvitationsSchema = Type.Object(
  {
    invitations: Type.Array(
      Type.Object(
        {
          invitation_ref: AccountInvitationRefSchema,
          project_ref: RelayProjectRefSchema,
          project_name: Type.String(),
          inviter_name: Type.String(),
          expires_at: IsoDateTimeStringSchema,
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export const AccountInvitationChangeSchema = Type.Object(
  {
    invitation_ref: AccountInvitationRefSchema,
    action: Type.Union([Type.Literal("accept"), Type.Literal("ignore")]),
  },
  { additionalProperties: false },
);
export const AccountInvitationResultSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("joined"), Type.Literal("ignored")]),
    project_ref: RelayProjectRefSchema,
  },
  { additionalProperties: false },
);
export type AccountProfile = Static<typeof AccountProfileSchema>;
export type AccountProfileChange = Static<typeof AccountProfileChangeSchema>;
export type AccountInvitations = Static<typeof AccountInvitationsSchema>;
export type AccountInvitationChange = Static<typeof AccountInvitationChangeSchema>;
export type AccountInvitationResult = Static<typeof AccountInvitationResultSchema>;
