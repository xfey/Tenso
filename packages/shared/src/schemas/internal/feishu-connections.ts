import { Type, type Static } from "@sinclair/typebox";
import {
  FeishuConnectionEntryRefSchema,
  FeishuConnectionProjectionSchema,
} from "../api/feishu-connections.js";

export const FEISHU_CONNECTION_CONTROL_PATH = "/internal/v1/feishu-connections";
export const FeishuConnectionControlRequestSchema = Type.Union([
  Type.Object(
    {
      action: Type.Literal("create_group"),
      operation_ref: Type.String({ pattern: "^idem_[0-7][0-9A-HJKMNP-TV-Z]{25}$" }),
      external_subject_ref: Type.String({ pattern: "^open_id:[A-Za-z0-9_-]{1,128}$" }),
      name: Type.String({ minLength: 1, maxLength: 80 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("connect_created_group"),
      operation_ref: Type.String({ pattern: "^idem_[0-7][0-9A-HJKMNP-TV-Z]{25}$" }),
      external_subject_ref: Type.String({ pattern: "^open_id:[A-Za-z0-9_-]{1,128}$" }),
      input: Type.String({ minLength: 1, maxLength: 256 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("resolve"),
      entry_ref: FeishuConnectionEntryRefSchema,
      diagnostic_id: Type.Optional(Type.String({ pattern: "^fdiag_[a-f0-9]{32}$" })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("connect"),
      entry_ref: FeishuConnectionEntryRefSchema,
      external_subject_ref: Type.String({ pattern: "^open_id:[A-Za-z0-9_-]{1,128}$" }),
      input: Type.String({ minLength: 1, maxLength: 256 }),
      diagnostic_id: Type.Optional(Type.String({ pattern: "^fdiag_[a-f0-9]{32}$" })),
    },
    { additionalProperties: false },
  ),
]);
export const FeishuConnectionControlResponseSchema = Type.Object(
  {
    installation_ref: Type.String({ minLength: 1, maxLength: 256 }),
    conversation_ref: Type.String({ pattern: "^oc_[A-Za-z0-9_-]{1,128}$" }),
    projection: FeishuConnectionProjectionSchema,
  },
  { additionalProperties: false },
);
export type FeishuConnectionControlRequest = Static<typeof FeishuConnectionControlRequestSchema>;
export type FeishuConnectionControlResponse = Static<typeof FeishuConnectionControlResponseSchema>;
