import { Type, type Static } from "@sinclair/typebox";
import { RelayProjectRefSchema, IsoDateTimeStringSchema } from "../domain/index.js";

const InvitationRef = Type.String({ pattern: "^join_token_[0-9A-HJKMNP-TV-Z]{26}$" });
export const ProjectInvitationsSchema = Type.Object(
  {
    relay_project_ref: RelayProjectRefSchema,
    display_name: Type.String(),
    can_manage: Type.Boolean(),
    email_enabled: Type.Boolean(),
    link_needs_reset: Type.Boolean(),
    link: Type.Union([
      Type.Null(),
      Type.Object(
        {
          invitation_ref: InvitationRef,
          url: Type.String(),
          expires_at: IsoDateTimeStringSchema,
        },
        { additionalProperties: false },
      ),
    ]),
    emails: Type.Array(
      Type.Object(
        {
          invitation_ref: InvitationRef,
          email: Type.String(),
          state: Type.Union([
            Type.Literal("queued"),
            Type.Literal("sent"),
            Type.Literal("failed"),
            Type.Literal("joined"),
          ]),
          expires_at: IsoDateTimeStringSchema,
          can_resend: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export const ProjectInvitationChangeSchema = Type.Union([
  Type.Object({ action: Type.Literal("ensure_link") }, { additionalProperties: false }),
  Type.Object(
    {
      action: Type.Literal("send_email"),
      email: Type.String({ minLength: 3, maxLength: 254 }),
      language: Type.Union([Type.Literal("en"), Type.Literal("zh-Hans")]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("revoke"), invitation_ref: InvitationRef },
    { additionalProperties: false },
  ),
]);
export const ProjectInvitationDispositionSchema = Type.Object(
  {
    kind: Type.Union([
      Type.Literal("ready"),
      Type.Literal("queued"),
      Type.Literal("already_member"),
      Type.Literal("revoked"),
    ]),
  },
  { additionalProperties: false },
);
export type ProjectInvitations = Static<typeof ProjectInvitationsSchema>;
export type ProjectInvitationChange = Static<typeof ProjectInvitationChangeSchema>;
export type ProjectInvitationDisposition = Static<typeof ProjectInvitationDispositionSchema>;
