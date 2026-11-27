import {
  CursorPageRequestSchema,
  ExecutionStatusProjectionSchema,
  GetRecoverySummariesRequestSchema,
  GetRecoverySummariesResponseSchema,
  GetRecoverySummaryResponseSchema,
  RetryTaskBodySchema,
  RetryTaskResponseSchema,
  TaskDetailProjectionSchema,
  TaskProjectionSchema,
  TaskRunResultsPageSchema,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import {
  RecoverySummaryIdPathParameter,
  TaskIdPathParameter,
} from "./openapi-path-parameters.js";

export const HOST_PROJECT_EXECUTION_OPENAPI_ROUTES = [
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/tasks/{task_id}`,
    summary: "Read one task projection.",
    tags: ["tasks"],
    parameters: [TaskIdPathParameter],
    responses: {
      200: { description: "Task projection.", schema: TaskProjectionSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/tasks/{task_id}/detail`,
    summary: "Read one task detail projection.",
    tags: ["tasks"],
    parameters: [TaskIdPathParameter],
    responses: {
      200: { description: "Task detail projection.", schema: TaskDetailProjectionSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/tasks/{task_id}/run-results`,
    summary: "Read task run result history.",
    tags: ["tasks"],
    parameters: [TaskIdPathParameter],
    querystring: CursorPageRequestSchema,
    responses: {
      200: { description: "Task run result history page.", schema: TaskRunResultsPageSchema },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/tasks/{task_id}/retry`,
    summary: "Retry the latest safely recoverable terminal failed task result.",
    tags: ["tasks"],
    parameters: [TaskIdPathParameter],
    requestBody: RetryTaskBodySchema,
    responses: {
      200: { description: "Task Retry command response.", schema: RetryTaskResponseSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/recovery-summaries`,
    summary: "Read recovery summary history.",
    tags: ["recovery"],
    querystring: GetRecoverySummariesRequestSchema,
    responses: {
      200: {
        description: "Recovery summary page.",
        schema: GetRecoverySummariesResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/recovery-summaries/{recovery_summary_id}`,
    summary: "Read one recovery summary.",
    tags: ["recovery"],
    parameters: [RecoverySummaryIdPathParameter],
    responses: {
      200: {
        description: "Recovery summary response.",
        schema: GetRecoverySummaryResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/execution-status`,
    summary: "Read current execution status.",
    tags: ["execution"],
    responses: {
      200: {
        description: "Execution status projection.",
        schema: ExecutionStatusProjectionSchema,
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
