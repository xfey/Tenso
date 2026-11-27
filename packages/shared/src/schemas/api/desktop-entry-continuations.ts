import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";

import type { RelayDesktopEntryContinuationRef } from "../../ids/index.js";
import { RelayDesktopEntryContinuationRefSchema } from "../domain/index.js";

export const DESKTOP_ENTRY_COMPLETION_TOKEN_LENGTH = 43;
export const DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH = 43;
export const DESKTOP_ENTRY_SEALED_IV_LENGTH = 16;
export const MAX_DESKTOP_ENTRY_SEALED_CIPHERTEXT_LENGTH = 4_096;

const Base64UrlTokenSchema = Type.String({
  pattern: "^[A-Za-z0-9_-]+$",
});

export const DesktopEntryCompletionTokenSchema = Type.String({
  ...Base64UrlTokenSchema,
  minLength: DESKTOP_ENTRY_COMPLETION_TOKEN_LENGTH,
  maxLength: DESKTOP_ENTRY_COMPLETION_TOKEN_LENGTH,
});

export const DesktopEntryPayloadKeySchema = Type.String({
  ...Base64UrlTokenSchema,
  minLength: DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH,
  maxLength: DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH,
});

export const SealedDesktopEntryPayloadSchema = Type.Object(
  {
    iv: Type.String({
      ...Base64UrlTokenSchema,
      minLength: DESKTOP_ENTRY_SEALED_IV_LENGTH,
      maxLength: DESKTOP_ENTRY_SEALED_IV_LENGTH,
    }),
    ciphertext: Type.String({
      ...Base64UrlTokenSchema,
      minLength: 24,
      maxLength: MAX_DESKTOP_ENTRY_SEALED_CIPHERTEXT_LENGTH,
    }),
  },
  { additionalProperties: false },
);

export const CreateDesktopEntryContinuationResponseSchema = Type.Object(
  {
    continuation_ref: RelayDesktopEntryContinuationRefSchema,
    completion_token: DesktopEntryCompletionTokenSchema,
    expires_at: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const DesktopEntryContinuationPendingProjectionSchema = Type.Object(
  {
    continuation_ref: RelayDesktopEntryContinuationRefSchema,
    status: Type.Literal("pending"),
    expires_at: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const DesktopEntryContinuationReadyProjectionSchema = Type.Object(
  {
    continuation_ref: RelayDesktopEntryContinuationRefSchema,
    status: Type.Literal("ready"),
    sealed_payload: SealedDesktopEntryPayloadSchema,
    expires_at: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const GetDesktopEntryContinuationResponseSchema = Type.Union([
  DesktopEntryContinuationPendingProjectionSchema,
  DesktopEntryContinuationReadyProjectionSchema,
]);

export const CompleteDesktopEntryContinuationBodySchema = Type.Object(
  {
    continuation_ref: RelayDesktopEntryContinuationRefSchema,
    sealed_payload: SealedDesktopEntryPayloadSchema,
  },
  { additionalProperties: false },
);

export const CompleteDesktopEntryContinuationResponseSchema = Type.Object(
  {
    status: Type.Literal("accepted"),
  },
  { additionalProperties: false },
);

export type SealedDesktopEntryPayload = Static<typeof SealedDesktopEntryPayloadSchema>;
export type CreateDesktopEntryContinuationResponse = {
  continuation_ref: RelayDesktopEntryContinuationRef;
  completion_token: string;
  expires_at: string;
};
export type GetDesktopEntryContinuationResponse =
  | {
      continuation_ref: RelayDesktopEntryContinuationRef;
      status: "pending";
      expires_at: string;
    }
  | {
      continuation_ref: RelayDesktopEntryContinuationRef;
      status: "ready";
      sealed_payload: SealedDesktopEntryPayload;
      expires_at: string;
    };
export type CompleteDesktopEntryContinuationBody = {
  continuation_ref: RelayDesktopEntryContinuationRef;
  sealed_payload: SealedDesktopEntryPayload;
};
