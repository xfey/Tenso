import { Type, type Static } from "@sinclair/typebox";
import { IsoDateTimeStringSchema, RelayProjectRefSchema } from "../domain/index.js";

// Account navigation metadata only. Feishu rows never confer workspace authority.
export const AccountProjectsSchema = Type.Object(
  {
    projects: Type.Array(
      Type.Object(
        {
          relay_project_ref: RelayProjectRefSchema,
          display_name: Type.String(),
          surface: Type.Union([Type.Literal("standalone"), Type.Literal("feishu")]),
          role: Type.Union([Type.Literal("owner"), Type.Literal("member")]),
          host_status: Type.Union([
            Type.Literal("online"),
            Type.Literal("offline"),
            Type.Literal("unknown"),
          ]),
          last_opened_at: Type.Optional(IsoDateTimeStringSchema),
        },
        { additionalProperties: false },
      ),
      { maxItems: 100 },
    ),
    truncated: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type AccountProjects = Static<typeof AccountProjectsSchema>;
