import { Type } from "@sinclair/typebox";
import type { Static, TString } from "@sinclair/typebox";

import { ID_PREFIXES, ULID_BODY_PATTERN } from "../../ids/index.js";
import type { IdPrefix } from "../../ids/index.js";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function prefixedIdSchema(prefix: IdPrefix, description?: string): TString {
  return Type.String({
    pattern: `^${escapeRegExp(prefix)}${ULID_BODY_PATTERN}$`,
    ...(description === undefined ? {} : { description }),
  });
}

export const IsoDateTimeStringSchema = Type.String({
  minLength: 1,
  description: "ISO 8601 date-time string",
});
export const CursorSchema = Type.String({ minLength: 1 });

export const ProjectSurfaceSchema = Type.Union([
  Type.Literal("standalone"),
  Type.Literal("feishu"),
]);
export const ProjectSurfaceProfileSchema = Type.Object(
  {
    kind: ProjectSurfaceSchema,
    version: Type.Literal(1),
  },
  { additionalProperties: false },
);

export const ProjectIdSchema = prefixedIdSchema(ID_PREFIXES.project, "ProjectId");
export const MessageIdSchema = prefixedIdSchema(ID_PREFIXES.message, "MessageId");
export const TaskModuleIdSchema = prefixedIdSchema(ID_PREFIXES.taskModule, "TaskModuleId");
export const TaskIdSchema = prefixedIdSchema(ID_PREFIXES.task, "TaskId");
export const RunResultIdSchema = prefixedIdSchema(ID_PREFIXES.runResult, "RunResultId");
export const RecoverySummaryIdSchema = prefixedIdSchema(
  ID_PREFIXES.recoverySummary,
  "RecoverySummaryId",
);
export const ActivityRefSchema = prefixedIdSchema(ID_PREFIXES.activity, "ActivityRef");
export const EventRefSchema = prefixedIdSchema(ID_PREFIXES.event, "EventRef");
export const WorkflowInvocationRefSchema = prefixedIdSchema(
  ID_PREFIXES.workflowInvocation,
  "WorkflowInvocationRef",
);
export const ClarificationThreadRefSchema = prefixedIdSchema(
  ID_PREFIXES.clarificationThread,
  "ClarificationThreadRef",
);
export const ClarificationRoundRefSchema = prefixedIdSchema(
  ID_PREFIXES.clarificationRound,
  "ClarificationRoundRef",
);
export const ClarificationInteractionResponseIdSchema = prefixedIdSchema(
  ID_PREFIXES.clarificationInteractionResponse,
  "ClarificationInteractionResponseId",
);
export const ApprovalRequestIdSchema = prefixedIdSchema(
  ID_PREFIXES.approvalRequest,
  "ApprovalRequestId",
);
export const IdempotencyKeySchema = prefixedIdSchema(ID_PREFIXES.idempotency, "IdempotencyKey");
export const RelayProjectRefSchema = prefixedIdSchema(ID_PREFIXES.relayProject, "RelayProjectRef");
export const RelayAccountRefSchema = prefixedIdSchema(ID_PREFIXES.relayAccount, "RelayAccountRef");
export const RelayMembershipRefSchema = prefixedIdSchema(
  ID_PREFIXES.relayMembership,
  "RelayMembershipRef",
);
export const RelayAccountSessionRefSchema = prefixedIdSchema(
  ID_PREFIXES.relayAccountSession,
  "RelayAccountSessionRef",
);
export const RelayClientSessionIdSchema = prefixedIdSchema(
  ID_PREFIXES.relayClientSession,
  "RelayClientSessionId",
);
export const RelayPlatformSessionBootstrapRefSchema = prefixedIdSchema(
  ID_PREFIXES.relayPlatformSessionBootstrap,
  "RelayPlatformSessionBootstrapRef",
);
export const RelayPlatformSessionRefSchema = prefixedIdSchema(
  ID_PREFIXES.relayPlatformSession,
  "RelayPlatformSessionRef",
);
export const RelayUploadRefSchema = prefixedIdSchema(ID_PREFIXES.relayUpload, "RelayUploadRef");
export const RelayAuthChallengeRefSchema = prefixedIdSchema(
  ID_PREFIXES.relayAuthChallenge,
  "RelayAuthChallengeRef",
);
export const RelayDesktopEntryContinuationRefSchema = prefixedIdSchema(
  ID_PREFIXES.relayDesktopEntryContinuation,
  "RelayDesktopEntryContinuationRef",
);
export const HostConnectionRefSchema = prefixedIdSchema(
  ID_PREFIXES.hostConnection,
  "HostConnectionRef",
);
export const JoinTokenRefSchema = prefixedIdSchema(ID_PREFIXES.joinToken, "JoinTokenRef");

export const WorkflowKindSchema = Type.Union([
  Type.Literal("project_context_bootstrap"),
  Type.Literal("scratchpad_refresh"),
  Type.Literal("task_compile"),
  Type.Literal("context_sync"),
  Type.Literal("reference_summary_refresh"),
  Type.Literal("recovery_check"),
  Type.Literal("follow_up_check"),
]);

export type WorkflowKindFromSchema = Static<typeof WorkflowKindSchema>;
