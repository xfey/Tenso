import { Type, type Static } from "@sinclair/typebox";
import { IsoDateTimeStringSchema, RelayProjectRefSchema } from "../domain/index.js";
export const ProjectNotificationSchema = Type.Object(
  {
    source_ref: Type.String({ pattern: "^[a-z_]+_[0-9A-HJKMNP-TV-Z]{26}$", maxLength: 80 }),
    kind: Type.Union([
      Type.Literal("completed"),
      Type.Literal("failed"),
      Type.Literal("needs_reply"),
    ]),
    occurred_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export const AccountNotificationsSchema = Type.Object(
  {
    notifications: Type.Array(
      Type.Object(
        {
          notification_ref: Type.String({ maxLength: 160 }),
          project_ref: RelayProjectRefSchema,
          project_name: Type.String(),
          kind: ProjectNotificationSchema.properties.kind,
          occurred_at: IsoDateTimeStringSchema,
        },
        { additionalProperties: false },
      ),
      { maxItems: 100 },
    ),
  },
  { additionalProperties: false },
);
export type ProjectNotification = Static<typeof ProjectNotificationSchema>;
export type AccountNotifications = Static<typeof AccountNotificationsSchema>;
