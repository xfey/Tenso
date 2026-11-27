import {
  ActiveApprovalProjectionSchema,
  DecideApprovalBodySchema,
  DecideApprovalResponseSchema,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { ApprovalRequestIdPathParameter } from "./openapi-path-parameters.js";

export const HOST_PROJECT_APPROVAL_OPENAPI_ROUTES = [
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/approvals/active`,
    summary: "Read the active app-server approval projection.",
    tags: ["approvals"],
    responses: {
      200: {
        description: "Active approval projection.",
        schema: ActiveApprovalProjectionSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/approvals/{approval_id}/decide`,
    summary: "Submit a decision for a pending app-server approval.",
    tags: ["approvals", "commands"],
    parameters: [ApprovalRequestIdPathParameter],
    requestBody: DecideApprovalBodySchema,
    responses: {
      200: {
        description: "Approval decision command disposition.",
        schema: DecideApprovalResponseSchema,
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
