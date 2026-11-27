import { Type, type Static } from "@sinclair/typebox";

import {
  FeishuDocumentSourceRefSchema,
  RefreshFeishuDocumentBodySchema,
} from "../api/feishu-documents.js";
import { RelayProjectRefSchema } from "../domain/index.js";

export const FEISHU_DOCUMENT_CONTROL_PATH = "/internal/v1/feishu-documents";
const authority = Type.Object(
  {
    project_ref: RelayProjectRefSchema,
    installation_ref: Type.String({ minLength: 1, maxLength: 512 }),
    binding_ref: Type.String({ minLength: 1, maxLength: 512 }),
    external_subject_ref: Type.String({ pattern: "^open_id:[A-Za-z0-9_-]{1,500}$" }),
    role: Type.Union([Type.Literal("owner"), Type.Literal("member")]),
  },
  { additionalProperties: false },
);
const common = {
  authority,
  diagnostic_id: Type.Optional(Type.String({ pattern: "^fdiag_[a-f0-9]{32}$" })),
};
// The private document locator travels only in this authenticated Relay -> Integration body.
export const FeishuDocumentControlRequestSchema = Type.Union([
  Type.Object({ ...common, action: Type.Literal("list") }, { additionalProperties: false }),
  Type.Object(
    {
      ...common,
      action: Type.Literal("connect"),
      document_id: Type.String({ pattern: "^[A-Za-z0-9]{27}$" }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      action: Type.Literal("connect_wiki"),
      node_token: Type.String({ pattern: "^[A-Za-z0-9]{1,999}$" }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      action: Type.Literal("refresh"),
      source_ref: FeishuDocumentSourceRefSchema,
      ...RefreshFeishuDocumentBodySchema.properties,
    },
    { additionalProperties: false },
  ),
]);
export type FeishuDocumentControlRequest = Static<typeof FeishuDocumentControlRequestSchema>;
