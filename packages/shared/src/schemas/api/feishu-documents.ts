import { Type, type Static } from "@sinclair/typebox";

import { IsoDateTimeStringSchema } from "../domain/index.js";

export const FEISHU_DOCUMENT_SOURCE_LIMIT = 100;
export const FeishuDocumentSourceRefSchema = Type.String({
  pattern: "^managed_ref_[a-f0-9]{32}$",
  maxLength: 44,
});
export const ConnectFeishuDocumentBodySchema = Type.Object(
  { document_url: Type.String({ minLength: 1, maxLength: 2_048 }) },
  { additionalProperties: false },
);
export const RefreshFeishuDocumentBodySchema = Type.Object(
  { expected_updated_at: IsoDateTimeStringSchema },
  { additionalProperties: false },
);
export const FeishuDocumentSourceSchema = Type.Object(
  {
    source_ref: FeishuDocumentSourceRefSchema,
    reference_path: Type.String({ pattern: "^docs/reference/feishu-docx-[a-f0-9]{12}\\.txt$" }),
    status: Type.Union([
      Type.Literal("syncing"),
      Type.Literal("current"),
      Type.Literal("waiting_for_host"),
      Type.Literal("retrying"),
      Type.Literal("authorization_required"),
      Type.Literal("permission_denied"),
      Type.Literal("failed"),
    ]),
    revision: Type.Union([Type.String({ maxLength: 512 }), Type.Null()]),
    last_checked_at: Type.Union([IsoDateTimeStringSchema, Type.Null()]),
    last_synced_at: Type.Union([IsoDateTimeStringSchema, Type.Null()]),
    next_attempt_at: Type.Union([IsoDateTimeStringSchema, Type.Null()]),
    updated_at: IsoDateTimeStringSchema,
    reason_code: Type.Union([Type.String({ pattern: "^[a-z][a-z0-9_]{0,95}$" }), Type.Null()]),
  },
  { additionalProperties: false },
);
export const FeishuDocumentSourcesSchema = Type.Object(
  {
    can_manage: Type.Boolean(),
    items: Type.Array(FeishuDocumentSourceSchema, { maxItems: FEISHU_DOCUMENT_SOURCE_LIMIT }),
  },
  { additionalProperties: false },
);

export type FeishuDocumentSource = Static<typeof FeishuDocumentSourceSchema>;
export type FeishuDocumentSources = Static<typeof FeishuDocumentSourcesSchema>;
export type ConnectFeishuDocumentBody = Static<typeof ConnectFeishuDocumentBodySchema>;
export type RefreshFeishuDocumentBody = Static<typeof RefreshFeishuDocumentBodySchema>;

export type FeishuDocumentLocator = { kind: "docx" | "wiki"; token: string };

/** Parse a locator, never fetch a caller-controlled URL. Wiki tokens are not Docx IDs. */
export function parseFeishuDocumentUrl(value: string): FeishuDocumentLocator | null {
  if (
    value.length > 2_048 ||
    Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    return null;
  const match =
    /^https:\/\/(?:[a-z0-9-]+\.)?(?:feishu\.cn|larksuite\.com)(?::443)?\/(docx|wiki)\/([a-z0-9]{1,999})\/?(?:[?#][^\s]*)?$/iu.exec(
      value.trim(),
    );
  if (match === null) return null;
  const kind = match[1]?.toLowerCase();
  const token = match[2];
  if (token === undefined || (kind !== "docx" && kind !== "wiki")) return null;
  if (kind === "docx" && token.length !== 27) return null;
  return { kind, token };
}

export function parseFeishuDocxUrl(value: string): string | null {
  const locator = parseFeishuDocumentUrl(value);
  return locator?.kind === "docx" ? locator.token : null;
}
