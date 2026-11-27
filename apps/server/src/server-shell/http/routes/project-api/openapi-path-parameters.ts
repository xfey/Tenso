import {
  SkillNameSchema,
  type BrowserFacingOpenApiParameter,
} from "@tutti/shared/schemas/api";
import {
  ApprovalRequestIdSchema,
  ClarificationRoundRefSchema,
  ClarificationThreadRefSchema,
  RecoverySummaryIdSchema,
  TaskIdSchema,
} from "@tutti/shared/schemas/domain";

export function pathParameter(
  name: string,
  schema: unknown,
  description: string,
): BrowserFacingOpenApiParameter {
  return {
    name,
    in: "path",
    required: true,
    description,
    schema,
  };
}

export const TaskIdPathParameter = pathParameter("task_id", TaskIdSchema, "Task id.");
export const RecoverySummaryIdPathParameter = pathParameter(
  "recovery_summary_id",
  RecoverySummaryIdSchema,
  "Recovery summary id.",
);
export const ApprovalRequestIdPathParameter = pathParameter(
  "approval_id",
  ApprovalRequestIdSchema,
  "Approval request id.",
);
export const ClarificationThreadIdPathParameter = pathParameter(
  "thread_id",
  ClarificationThreadRefSchema,
  "Clarification thread id.",
);
export const ClarificationRoundIdPathParameter = pathParameter(
  "round_id",
  ClarificationRoundRefSchema,
  "Clarification round id.",
);
export const SkillNamePathParameter = pathParameter(
  "skill_name",
  SkillNameSchema,
  "Skill name.",
);
