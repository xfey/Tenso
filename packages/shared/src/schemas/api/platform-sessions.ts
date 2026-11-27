import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";

import {
  IsoDateTimeStringSchema,
  RelayAccountRefSchema,
  RelayPlatformSessionRefSchema,
  RelayProjectRefSchema,
} from "../domain/index.js";

export const FEISHU_H5_AUTHORIZATION_CODE_MAX_LENGTH = 2_048;
export const FEISHU_H5_REQUIRED_USER_SCOPE = "im:chat.members:read";
export const FEISHU_DOCX_REQUIRED_USER_SCOPE = "docx:document:readonly";
export const FEISHU_DOCX_READWRITE_USER_SCOPE = "docx:document";
export const FEISHU_OFFLINE_ACCESS_SCOPE = "offline_access";
export const FEISHU_WIKI_REQUIRED_USER_SCOPE = "wiki:node:read";
export const FEISHU_DRIVE_DOWNLOAD_USER_SCOPE = "drive:file:download";
export type FeishuDocumentAuthorizationProfile = "docx" | "wiki_docx" | "drive_file";
export const FEISHU_PLATFORM_STATE_LENGTH = 43;
export const FEISHU_BROWSER_HANDOFF_TOKEN_LENGTH = 43;

export function hasFeishuDocxReadCapability(scopes: readonly string[]): boolean {
  return scopes.some(
    (scope) =>
      scope === FEISHU_DOCX_REQUIRED_USER_SCOPE || scope === FEISHU_DOCX_READWRITE_USER_SCOPE,
  );
}

export function hasFeishuWikiReadCapability(scopes: readonly string[]): boolean {
  return scopes.some((scope) =>
    [FEISHU_WIKI_REQUIRED_USER_SCOPE, "wiki:wiki:readonly", "wiki:wiki"].includes(scope),
  );
}

export function hasFeishuDriveDownloadCapability(scopes: readonly string[]): boolean {
  return scopes.some((scope) =>
    [
      FEISHU_DRIVE_DOWNLOAD_USER_SCOPE,
      "drive:drive",
      "drive:drive:readonly",
      "drive:file",
      "drive:file:readonly",
    ].includes(scope),
  );
}

export const FeishuDocumentAuthorizationBootstrapBodySchema = Type.Object(
  {
    profile: Type.Optional(
      Type.Union([Type.Literal("docx"), Type.Literal("wiki_docx"), Type.Literal("drive_file")]),
    ),
  },
  { additionalProperties: false },
);

export const FeishuPlatformStateSchema = Type.String({
  minLength: FEISHU_PLATFORM_STATE_LENGTH,
  maxLength: FEISHU_PLATFORM_STATE_LENGTH,
  pattern: "^[A-Za-z0-9_-]+$",
});

export const FeishuBrowserHandoffTokenSchema = Type.String({
  minLength: FEISHU_BROWSER_HANDOFF_TOKEN_LENGTH,
  maxLength: FEISHU_BROWSER_HANDOFF_TOKEN_LENGTH,
  pattern: "^[A-Za-z0-9_-]+$",
});

export const FeishuPlatformSessionBootstrapBodySchema = Type.Object(
  { relay_project_ref: RelayProjectRefSchema },
  { additionalProperties: false },
);

export const FeishuPlatformSessionBootstrapResponseSchema = Type.Object(
  {
    platform: Type.Literal("feishu"),
    app_id: Type.String({ minLength: 1, maxLength: 128, pattern: "^cli_[A-Za-z0-9]+$" }),
    state: FeishuPlatformStateSchema,
    expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const FeishuPlatformSessionExchangeBodySchema = Type.Object(
  {
    relay_project_ref: RelayProjectRefSchema,
    state: FeishuPlatformStateSchema,
    authorization_code: Type.String({
      minLength: 1,
      maxLength: FEISHU_H5_AUTHORIZATION_CODE_MAX_LENGTH,
      pattern: "^[^\\u0000-\\u001f\\u007f]+$",
    }),
  },
  { additionalProperties: false },
);

export const FeishuPlatformSessionProjectionSchema = Type.Object(
  {
    platform: Type.Literal("feishu"),
    project: Type.Object(
      {
        relay_project_ref: RelayProjectRefSchema,
        display_name: Type.String({ minLength: 1, maxLength: 256 }),
      },
      { additionalProperties: false },
    ),
    account: Type.Object(
      {
        account_ref: RelayAccountRefSchema,
        display_name: Type.String({ minLength: 1, maxLength: 256 }),
      },
      { additionalProperties: false },
    ),
    membership: Type.Object(
      { label: Type.Union([Type.Literal("owner"), Type.Literal("member")]) },
      { additionalProperties: false },
    ),
    session: Type.Object(
      {
        platform_session_ref: RelayPlatformSessionRefSchema,
        expires_at: IsoDateTimeStringSchema,
        transport: Type.Literal("http_only_cookie"),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const FeishuDocumentAuthorizationBootstrapResponseSchema = Type.Object(
  {
    platform: Type.Literal("feishu"),
    app_id: Type.String({ minLength: 1, maxLength: 128, pattern: "^cli_[A-Za-z0-9]+$" }),
    state: FeishuPlatformStateSchema,
    authorization_scopes: Type.Union([
      Type.Tuple([
        Type.Literal(FEISHU_DOCX_REQUIRED_USER_SCOPE),
        Type.Literal(FEISHU_OFFLINE_ACCESS_SCOPE),
        Type.Literal(FEISHU_DRIVE_DOWNLOAD_USER_SCOPE),
      ]),
      Type.Tuple([
        Type.Literal(FEISHU_DOCX_REQUIRED_USER_SCOPE),
        Type.Literal(FEISHU_OFFLINE_ACCESS_SCOPE),
      ]),
      Type.Tuple([
        Type.Literal(FEISHU_DOCX_REQUIRED_USER_SCOPE),
        Type.Literal(FEISHU_OFFLINE_ACCESS_SCOPE),
        Type.Literal(FEISHU_WIKI_REQUIRED_USER_SCOPE),
      ]),
    ]),
    expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const FeishuDocumentAuthorizationExchangeBodySchema = Type.Object(
  {
    state: FeishuPlatformStateSchema,
    authorization_code: Type.String({
      minLength: 1,
      maxLength: FEISHU_H5_AUTHORIZATION_CODE_MAX_LENGTH,
      pattern: "^[^\\u0000-\\u001f\\u007f]+$",
    }),
  },
  { additionalProperties: false },
);

export const FeishuDocumentAuthorizationProjectionSchema = Type.Object(
  {
    platform: Type.Literal("feishu"),
    status: Type.Literal("authorized"),
    authorized_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const FeishuBrowserHandoffResponseSchema = Type.Object(
  {
    platform: Type.Literal("feishu"),
    relay_project_ref: RelayProjectRefSchema,
    handoff_token: FeishuBrowserHandoffTokenSchema,
    expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);

export const ConsumeFeishuBrowserHandoffBodySchema = Type.Object(
  {
    relay_project_ref: RelayProjectRefSchema,
    handoff_token: FeishuBrowserHandoffTokenSchema,
  },
  { additionalProperties: false },
);

export type FeishuPlatformSessionBootstrapBody = Static<
  typeof FeishuPlatformSessionBootstrapBodySchema
>;
export type FeishuPlatformSessionBootstrapResponse = Static<
  typeof FeishuPlatformSessionBootstrapResponseSchema
>;
export type FeishuPlatformSessionExchangeBody = Static<
  typeof FeishuPlatformSessionExchangeBodySchema
>;
export type FeishuPlatformSessionProjection = Static<typeof FeishuPlatformSessionProjectionSchema>;
export type FeishuDocumentAuthorizationBootstrapResponse = Static<
  typeof FeishuDocumentAuthorizationBootstrapResponseSchema
>;
export type FeishuDocumentAuthorizationExchangeBody = Static<
  typeof FeishuDocumentAuthorizationExchangeBodySchema
>;
export type FeishuDocumentAuthorizationProjection = Static<
  typeof FeishuDocumentAuthorizationProjectionSchema
>;
export type FeishuBrowserHandoffResponse = Static<typeof FeishuBrowserHandoffResponseSchema>;
export type ConsumeFeishuBrowserHandoffBody = Static<typeof ConsumeFeishuBrowserHandoffBodySchema>;
