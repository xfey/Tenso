import { Type, type Static } from "@sinclair/typebox";
import {
  ActivityRefSchema,
  ClarificationRoundRefSchema,
  IdempotencyKeySchema,
  IsoDateTimeStringSchema,
  MessageIdSchema,
  WorkflowInvocationRefSchema,
} from "../domain/index.js";

// Shared vocabulary, not a second Task/Run state machine. Add operation kinds only
// when an authoritative adapter and its query contract actually exist.
const diagnosticToken = Type.String({ pattern: "^[A-Za-z0-9_.:/ -]{1,128}$" });
export const ProcedureFailureDiagnosticsSchema = Type.Object(
  {
    error_name: diagnosticToken,
    error_code: Type.Optional(diagnosticToken),
    error_details: Type.Optional(
      Type.Object(
        {
          turn_status: Type.Optional(diagnosticToken),
          turn_error_code: Type.Optional(diagnosticToken),
          turn_error_http_status: Type.Optional(Type.Integer({ minimum: 100, maximum: 599 })),
          turn_timeout_ms: Type.Optional(Type.Number({ minimum: 0 })),
          notification_count: Type.Optional(Type.Integer({ minimum: 0 })),
          output_parse_reason: Type.Optional(diagnosticToken),
          agent_output_chars: Type.Optional(Type.Integer({ minimum: 0 })),
          json_candidate_count: Type.Optional(Type.Integer({ minimum: 0 })),
          agent_message_count: Type.Optional(Type.Integer({ minimum: 0 })),
          completed_tool_count: Type.Optional(Type.Integer({ minimum: 0 })),
          file_tool_count: Type.Optional(Type.Integer({ minimum: 0 })),
          server_request_methods: Type.Optional(Type.Array(diagnosticToken, { maxItems: 20 })),
          notification_methods: Type.Optional(Type.Array(diagnosticToken, { maxItems: 20 })),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type ProcedureFailureDiagnostics = Static<typeof ProcedureFailureDiagnosticsSchema>;
export const OperationFailureSchema = Type.Object(
  {
    code: Type.String({ pattern: "^[a-z][a-z0-9_]{0,63}$" }),
    category: Type.Union(
      (
        ["capacity", "access", "configuration", "dependency", "interrupted", "internal"] as const
      ).map((value) => Type.Literal(value)),
    ),
    recovery: Type.Union(
      (
        ["resend_request", "check_provider", "restart_host", "contact_support", "none"] as const
      ).map((value) => Type.Literal(value)),
    ),
    diagnostic_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,128}$" }),
    diagnostics: Type.Optional(ProcedureFailureDiagnosticsSchema),
  },
  { additionalProperties: false },
);

const common = {
  operation: Type.Object(
    { kind: Type.Literal("chat_answer"), ref: MessageIdSchema },
    { additionalProperties: false },
  ),
  revision: Type.Integer({ minimum: 1 }),
  created_at: IsoDateTimeStringSchema,
  updated_at: IsoDateTimeStringSchema,
};

export const ChatRequestStatusSchema = Type.Union([
  Type.Object(
    { ...common, status: Type.Literal("queued"), phase: Type.Literal("queue") },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      status: Type.Literal("running"),
      phase: Type.Union([Type.Literal("workspace_wait"), Type.Literal("answer")]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      status: Type.Literal("succeeded"),
      phase: Type.Literal("settled"),
      response_message_id: MessageIdSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      status: Type.Literal("failed"),
      phase: Type.Literal("settled"),
      failure: OperationFailureSchema,
      response_message_id: Type.Optional(MessageIdSchema),
    },
    { additionalProperties: false },
  ),
]);

export type OperationFailure = Static<typeof OperationFailureSchema>;
export type ChatRequestStatus = Static<typeof ChatRequestStatusSchema>;

// Additional diagnosis, never authority to retry. Keep the original error_code
// and model-facing summary; historical results may omit this projection.
export const RuntimeFailureSchema = Type.Object(
  {
    code: Type.String({ pattern: "^[a-z][a-z0-9_]{0,63}$" }),
    phase: Type.Union(
      (
        [
          "preparing",
          "executing",
          "finalizing",
          "validating",
          "saving",
          "recovering",
          "unknown",
        ] as const
      ).map((value) => Type.Literal(value)),
    ),
  },
  { additionalProperties: false },
);
export type RuntimeFailure = Static<typeof RuntimeFailureSchema>;

const submission = {
  operation: Type.Object(
    { kind: Type.Literal("worklist_submit"), ref: WorkflowInvocationRefSchema },
    { additionalProperties: false },
  ),
  created_at: IsoDateTimeStringSchema,
  activity_ref: ActivityRefSchema,
};
export const WorklistSubmissionStatusSchema = Type.Union([
  Type.Object(
    {
      ...submission,
      status: Type.Literal("running"),
      phase: Type.Union([
        Type.Literal("preparing"),
        Type.Literal("scratchpad_refresh"),
        Type.Literal("reference_summary_refresh"),
        Type.Literal("project_context_bootstrap"),
        Type.Literal("task_compile"),
      ]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...submission,
      status: Type.Literal("waiting_input"),
      phase: Type.Literal("clarification"),
      round_id: ClarificationRoundRefSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...submission, status: Type.Literal("succeeded"), phase: Type.Literal("settled") },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...submission,
      status: Type.Literal("failed"),
      phase: Type.Literal("settled"),
      failure: OperationFailureSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...submission, status: Type.Literal("unknown"), phase: Type.Literal("unconfirmed") },
    { additionalProperties: false },
  ),
]);
export const CurrentWorklistSubmissionSchema = Type.Object(
  { request: Type.Union([WorklistSubmissionStatusSchema, Type.Null()]) },
  { additionalProperties: false },
);
export type WorklistSubmissionStatus = Static<typeof WorklistSubmissionStatusSchema>;
export type CurrentWorklistSubmission = Static<typeof CurrentWorklistSubmissionSchema>;
export const WorklistSubmissionQuerySchema = Type.Object(
  {
    workflow_ref: Type.Optional(WorkflowInvocationRefSchema),
    command_id: Type.Optional(IdempotencyKeySchema),
  },
  { additionalProperties: false, maxProperties: 1 },
);
export type WorklistSubmissionQuery = Static<typeof WorklistSubmissionQuerySchema>;
