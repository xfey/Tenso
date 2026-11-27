import { Type, type Static } from "@sinclair/typebox";
import { IsoDateTimeStringSchema } from "../domain/index.js";
import { parseFeishuDocumentUrl } from "./feishu-documents.js";

export type FeishuExternalReferenceLocator = { kind: "docx" | "wiki" | "file"; token: string };

/** Private locator parsing only; callers must never fetch the supplied URL. */
export function parseFeishuExternalReferenceInput(
  value: string,
): FeishuExternalReferenceLocator | null {
  if (
    value.length > 2048 ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    return null;
  const input = value.trim();
  if (/^[A-Za-z0-9]{27}$/u.test(input)) return { kind: "docx", token: input };
  const document = parseFeishuDocumentUrl(input);
  if (document) return document;
  const file =
    /^https:\/\/(?:[a-z0-9-]+\.)?(?:feishu\.cn|larksuite\.com)(?::443)?\/file\/([a-z0-9]{1,256})\/?(?:[?#][^\s]*)?$/iu.exec(
      input,
    );
  return file?.[1] ? { kind: "file", token: file[1] } : null;
}

export const ExternalReferenceRefSchema = Type.String({ pattern: "^external_ref_[a-f0-9]{32}$" });
export const ReferenceAuthorizationRefSchema = Type.String({ pattern: "^ref_auth_[a-f0-9]{32}$" });
export const ReferenceAuthorizationProfileSchema = Type.Union([
  Type.Literal("docx"),
  Type.Literal("wiki_docx"),
  Type.Literal("drive_file"),
]);
export const ReferenceAuthorizationSchema = Type.Object(
  {
    authorization_ref: ReferenceAuthorizationRefSchema,
    profile: ReferenceAuthorizationProfileSchema,
    status: Type.Union([
      Type.Literal("pending"),
      Type.Literal("authorized"),
      Type.Literal("expired"),
    ]),
    expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export const ReferenceAuthorizationRequiredSchema = Type.Object(
  {
    kind: Type.Literal("authorization_required"),
    authorization: ReferenceAuthorizationSchema,
  },
  { additionalProperties: false },
);
export type ReferenceAuthorization = Static<typeof ReferenceAuthorizationSchema>;
export type ReferenceAuthorizationRequired = Static<typeof ReferenceAuthorizationRequiredSchema>;
export const ReferenceSubmissionRefSchema = Type.String({
  pattern: "^ref_submission_[a-f0-9]{32}$",
});
export const ReferenceSubmissionSchema = Type.Object(
  {
    submission_ref: ReferenceSubmissionRefSchema,
    kind: Type.Union([Type.Literal("docx"), Type.Literal("wiki"), Type.Literal("file")]),
    created_at: IsoDateTimeStringSchema,
    expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export const ExternalReferenceDescriptorSchema = Type.Object(
  {
    source_ref: ExternalReferenceRefSchema,
    kind: Type.Union([
      Type.Literal("feishu_docx"),
      Type.Literal("feishu_drive_file"),
      Type.Literal("feishu_file"),
      Type.Literal("feishu_image"),
    ]),
    name: Type.String({ minLength: 1, maxLength: 240 }),
    created_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export const ExternalReferenceListSchema = Type.Object(
  {
    can_register: Type.Boolean(),
    items: Type.Array(ExternalReferenceDescriptorSchema, { maxItems: 500 }),
    pending: Type.Optional(Type.Array(ReferenceSubmissionSchema, { maxItems: 20 })),
  },
  { additionalProperties: false },
);
export const RegisterExternalReferenceBodySchema = Type.Union([
  Type.Object(
    { authorization_ref: ReferenceAuthorizationRefSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      document_url: Type.String({ minLength: 1, maxLength: 2048 }),
    },
    { additionalProperties: false },
  ),
  Type.Object({ submission_ref: ReferenceSubmissionRefSchema }, { additionalProperties: false }),
]);
export type RegisterExternalReferenceBody = Static<typeof RegisterExternalReferenceBodySchema>;
export type ReferenceSubmission = Static<typeof ReferenceSubmissionSchema>;
export type ExternalReferenceDescriptor = Static<typeof ExternalReferenceDescriptorSchema>;
export type ExternalReferenceList = Static<typeof ExternalReferenceListSchema>;
