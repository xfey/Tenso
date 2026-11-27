import { Type } from "@sinclair/typebox";

import { IsoDateTimeStringSchema } from "../domain/index.js";

import {
  InterruptedCommandDispositionSchema,
  NonEmptyStringSchema,
  commandEnvelopeSchema,
  commandResponseSchema,
} from "./primitives.js";

export const MAX_PROVIDER_MODEL_NAME_LENGTH = 256;

export const ProviderModelNameSchema = Type.String({
  minLength: 1,
  maxLength: MAX_PROVIDER_MODEL_NAME_LENGTH,
  pattern: "^\\S(?:.*\\S)?$",
});

export const ProviderConfigInvalidReasonCodeSchema = Type.Union([
  Type.Literal("provider_request_rejected"),
  Type.Literal("provider_auth_invalid"),
  Type.Literal("provider_quota_or_billing_required"),
  Type.Literal("provider_rate_limited"),
  Type.Literal("provider_model_unavailable"),
  Type.Literal("provider_network_error"),
  Type.Literal("unknown"),
]);

export const ProviderUnavailableReasonCodeSchema = ProviderConfigInvalidReasonCodeSchema;

export const ProviderModelValidationFailureReasonSchema = Type.Union([
  Type.Literal("provider_request_rejected"),
  Type.Literal("provider_auth_invalid"),
  Type.Literal("provider_quota_or_billing_required"),
  Type.Literal("provider_rate_limited"),
  Type.Literal("provider_model_unavailable"),
  Type.Literal("provider_network_error"),
]);

export const ProjectProviderUnavailableReasonSchema = Type.Union([
  Type.Literal("managed_model_fixed"),
  Type.Literal("provider_not_configured"),
  Type.Literal("provider_config_invalid"),
  Type.Literal("provider_credential_missing"),
]);

export const ProviderModelDiscoveryUnavailableReasonSchema = Type.Union([
  Type.Literal("model_list_unavailable"),
  Type.Literal("model_list_empty"),
  ProjectProviderUnavailableReasonSchema,
]);

export const GetProviderModelsResponseSchema = Type.Union([
  Type.Object(
    {
      status: Type.Literal("available"),
      models: Type.Array(ProviderModelNameSchema),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("unavailable"),
      reason: ProviderModelDiscoveryUnavailableReasonSchema,
    },
    { additionalProperties: false },
  ),
]);

export const UpdateProviderDefaultModelPayloadSchema = Type.Object(
  {
    default_model: ProviderModelNameSchema,
    expected_default_model: ProviderModelNameSchema,
  },
  { additionalProperties: false },
);

export const UpdateProviderDefaultModelDispositionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("updated") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("unchanged") }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("stale_default_model"),
      current_default_model: ProviderModelNameSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("validation_failed"),
      reason: ProviderModelValidationFailureReasonSchema,
      retryable: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("provider_unavailable"),
      reason: ProjectProviderUnavailableReasonSchema,
    },
    { additionalProperties: false },
  ),
  InterruptedCommandDispositionSchema,
]);

export const UpdateProviderDefaultModelBodySchema = commandEnvelopeSchema(
  UpdateProviderDefaultModelPayloadSchema,
);

export const UpdateProviderDefaultModelResponseSchema = commandResponseSchema(
  UpdateProviderDefaultModelDispositionSchema,
);

export const ProviderConfigProjectionSchema = Type.Union([
  Type.Object({ status: Type.Literal("not_configured") }, { additionalProperties: false }),
  Type.Object(
    {
      status: Type.Literal("managed"),
      funding_kind: Type.Literal("trial"),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("configured"),
      provider: Type.Literal("openai"),
      auth_kind: Type.Literal("api_key"),
      redacted_key: NonEmptyStringSchema,
      default_model: NonEmptyStringSchema,
      validated_at: IsoDateTimeStringSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("invalid"),
      provider: Type.Optional(Type.Literal("openai")),
      auth_kind: Type.Optional(Type.Literal("api_key")),
      redacted_key: Type.Optional(NonEmptyStringSchema),
      default_model: Type.Optional(NonEmptyStringSchema),
      validated_at: Type.Optional(IsoDateTimeStringSchema),
      invalid_reason_code: Type.Optional(ProviderConfigInvalidReasonCodeSchema),
    },
    { additionalProperties: false },
  ),
]);
