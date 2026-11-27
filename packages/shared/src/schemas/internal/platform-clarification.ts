import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  ClarificationRoundRefSchema,
  IdempotencyKeySchema,
  RelayProjectRefSchema,
} from "../domain/index.js";
import {
  ActiveClarificationProjectionSchema,
  GetClarificationRoundResponseSchema,
  SubmitClarificationRoundResponseSchema,
} from "../api/clarifications.js";
import type { SubmitClarificationRoundResponse } from "../api/types.js";
import {
  ExternalObjectRefSchema,
  ExternalSubjectLocatorSchema,
  IntegrationOwnedRefSchema,
  PlatformConversationLocatorSchema,
  TrustedDevelopmentBotActorContextSchema,
  TrustedHumanIntegrationActorContextSchema,
} from "./platform-integration.js";

export const INTEGRATION_CLARIFICATION_TUNNEL_PATH = "/internal/integration/v1/clarification";
export const INTEGRATION_CLARIFICATION_CONTROL_PATH =
  "/integration-control/v1/projects/:relayProjectRef/clarification";
const requestProperties = {
  lifecycle_version: Type.Optional(Type.Integer({ minimum: 1 })),
  protocol_version: Type.Literal(1),
  command_id: IdempotencyKeySchema,
  relay_project_ref: RelayProjectRefSchema,
  binding_ref: IntegrationOwnedRefSchema,
  operation_ref: IntegrationOwnedRefSchema,
  conversation: PlatformConversationLocatorSchema,
  external_subject: ExternalSubjectLocatorSchema,
  origin: Type.Union([
    Type.Object({ kind: Type.Literal("development_operator") }, { additionalProperties: false }),
    Type.Object(
      {
        kind: Type.Literal("card_callback"),
        message_ref: ExternalObjectRefSchema,
        action_ref: IntegrationOwnedRefSchema,
      },
      { additionalProperties: false },
    ),
  ]),
  operation: Type.Union([
    Type.Object(
      { kind: Type.Literal("query"), round_id: Type.Optional(ClarificationRoundRefSchema) },
      { additionalProperties: false },
    ),
    Type.Object(
      {
        kind: Type.Literal("submit"),
        round_id: ClarificationRoundRefSchema,
        expected_answer_revision: Type.Integer({ minimum: 0 }),
      },
      { additionalProperties: false },
    ),
  ]),
};
export const IntegrationClarificationRequestSchema = Type.Object(requestProperties, {
  additionalProperties: false,
});
export const TrustedClarificationCommandSchema = Type.Object(
  {
    ...requestProperties,
    actor: Type.Union([
      TrustedHumanIntegrationActorContextSchema,
      TrustedDevelopmentBotActorContextSchema,
    ]),
  },
  { additionalProperties: false },
);
export const IntegrationClarificationResponseSchema = Type.Object(
  {
    protocol_version: Type.Literal(1),
    disposition: Type.Union([
      Type.Object(
        {
          kind: Type.Literal("queried"),
          active: ActiveClarificationProjectionSchema,
          selected: Type.Optional(GetClarificationRoundResponseSchema),
        },
        { additionalProperties: false },
      ),
      Type.Object(
        { kind: Type.Literal("submitted"), response: SubmitClarificationRoundResponseSchema },
        { additionalProperties: false },
      ),
      Type.Object(
        {
          kind: Type.Union([Type.Literal("invalid"), Type.Literal("unauthorized")]),
          reason_code: Type.String({ minLength: 1, maxLength: 128 }),
        },
        { additionalProperties: false },
      ),
      Type.Object(
        {
          kind: Type.Literal("unavailable"),
          retryable: Type.Boolean(),
          reason_code: Type.String({ minLength: 1, maxLength: 128 }),
        },
        { additionalProperties: false },
      ),
    ]),
  },
  { additionalProperties: false },
);
export type IntegrationClarificationRequest = Static<typeof IntegrationClarificationRequestSchema>;
export type TrustedClarificationCommand = Static<typeof TrustedClarificationCommandSchema>;
type StaticResponse = Static<typeof IntegrationClarificationResponseSchema>;
export type IntegrationClarificationResponse = {
  protocol_version: 1;
  disposition:
    | Exclude<StaticResponse["disposition"], { kind: "submitted" }>
    | { kind: "submitted"; response: SubmitClarificationRoundResponse };
};

function validRequest(value: IntegrationClarificationRequest) {
  const installation = value.conversation.installation;
  const subject = value.external_subject;
  return (
    installation.platform === "feishu" &&
    subject.installation.platform === installation.platform &&
    subject.installation.installation_ref === installation.installation_ref &&
    (value.origin.kind === "development_operator"
      ? subject.subject_kind === "bot"
      : subject.subject_kind === "human" && value.operation.kind === "submit")
  );
}
export function isIntegrationClarificationRequest(
  value: unknown,
): value is IntegrationClarificationRequest {
  return Value.Check(IntegrationClarificationRequestSchema, value) && validRequest(value);
}
export function isTrustedClarificationCommand(
  value: unknown,
): value is TrustedClarificationCommand {
  if (!Value.Check(TrustedClarificationCommandSchema, value) || !validRequest(value)) return false;
  const actor = value.actor;
  return (
    actor.binding_ref === value.binding_ref &&
    actor.membership.relay_project_ref === value.relay_project_ref &&
    actor.external_subject.subject_ref === value.external_subject.subject_ref &&
    actor.external_subject.subject_kind === value.external_subject.subject_kind &&
    actor.external_subject.installation.platform === value.conversation.installation.platform &&
    actor.external_subject.installation.installation_ref ===
      value.conversation.installation.installation_ref &&
    (value.origin.kind === "development_operator"
      ? actor.kind === "bot" && actor.membership.label === "member"
      : actor.kind === "human" && actor.channel === "platform_card_callback")
  );
}
export function isIntegrationClarificationResponse(
  value: unknown,
): value is IntegrationClarificationResponse {
  return Value.Check(IntegrationClarificationResponseSchema, value);
}
