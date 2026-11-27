import {
  ActiveClarificationProjectionSchema,
  ChatRequestStatusSchema,
  CurrentWorklistSubmissionSchema,
  WorklistSubmissionQuerySchema,
  GetClarificationRoundMessagesRequestSchema,
  GetClarificationRoundResponseSchema,
  GetClarificationThreadResponseSchema,
  GetMessagesRequestSchema,
  MessageWindowSchema,
  RunSchedulerNowBodySchema,
  RunSchedulerNowResponseSchema,
  ScratchpadProjectionSchema,
  SendClarificationRoundMessageBodySchema,
  SendClarificationRoundMessageResponseSchema,
  SendMainChatMessageResponseSchema,
  SubmitClarificationRoundBodySchema,
  SubmitClarificationRoundResponseSchema,
  SubmitWorklistBodySchema,
  SubmitWorklistResponseSchema,
  WorklistProjectionSchema,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { MessageIdSchema } from "@tutti/shared/schemas/domain";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import {
  EventStreamResponseSchema,
  GetEventsRequestSchema,
  SendMainChatMessageBodySchema,
} from "./schemas.js";
import {
  ClarificationRoundIdPathParameter,
  pathParameter,
  ClarificationThreadIdPathParameter,
} from "./openapi-path-parameters.js";

export const HOST_PROJECT_COLLABORATION_OPENAPI_ROUTES = [
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/worklist/submission`,
    summary: "Read the latest or identified Submit operation; acceptance is not completion.",
    tags: ["worklist"],
    querystring: WorklistSubmissionQuerySchema,
    responses: {
      200: {
        description: "Submission evidence or null when not recorded.",
        schema: CurrentWorklistSubmissionSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/chat-requests/{message_id}`,
    summary: "Read a durable answer request by its trigger message id.",
    tags: ["messages"],
    parameters: [pathParameter("message_id", MessageIdSchema, "Original question message id.")],
    responses: {
      200: {
        description: "Host processing status, not platform delivery status.",
        schema: ChatRequestStatusSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/messages`,
    summary: "Read the main chat message window.",
    tags: ["messages"],
    querystring: GetMessagesRequestSchema,
    responses: {
      200: { description: "Main chat message window.", schema: MessageWindowSchema },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/messages`,
    summary: "Append a main chat message.",
    tags: ["messages", "commands"],
    requestBody: SendMainChatMessageBodySchema,
    responses: {
      200: {
        description: "Main chat message command disposition.",
        schema: SendMainChatMessageResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/events`,
    summary: "Open the workspace SSE stream.",
    tags: ["events"],
    querystring: GetEventsRequestSchema,
    responses: {
      200: {
        description: "Workspace server-sent event stream.",
        contentType: "text/event-stream",
        schema: EventStreamResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/scratchpad`,
    summary: "Read the current Scratchpad projection.",
    tags: ["scratchpad"],
    responses: {
      200: { description: "Scratchpad projection.", schema: ScratchpadProjectionSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/worklist`,
    summary: "Read the full Worklist projection.",
    tags: ["worklist"],
    responses: {
      200: { description: "Worklist projection.", schema: WorklistProjectionSchema },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/worklist/submit`,
    summary: "Submit Scratchpad into the formal Worklist flow.",
    tags: ["worklist", "commands"],
    requestBody: SubmitWorklistBodySchema,
    responses: {
      200: {
        description: "Worklist submit command disposition.",
        schema: SubmitWorklistResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/scheduler/run-now`,
    summary: "Run the scheduler for the next executable todo task.",
    tags: ["scheduler", "commands"],
    requestBody: RunSchedulerNowBodySchema,
    responses: {
      200: {
        description: "Scheduler run-now command disposition.",
        schema: RunSchedulerNowResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/clarifications/active`,
    summary: "Read the active clarification projection.",
    tags: ["clarifications"],
    responses: {
      200: {
        description: "Active clarification projection.",
        schema: ActiveClarificationProjectionSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/clarifications/{thread_id}`,
    summary: "Read a clarification thread.",
    tags: ["clarifications"],
    parameters: [ClarificationThreadIdPathParameter],
    responses: {
      200: {
        description: "Clarification thread response.",
        schema: GetClarificationThreadResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/clarifications/rounds/{round_id}`,
    summary: "Read one clarification round.",
    tags: ["clarifications"],
    parameters: [ClarificationRoundIdPathParameter],
    responses: {
      200: {
        description: "Clarification round response.",
        schema: GetClarificationRoundResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/clarifications/rounds/{round_id}/messages`,
    summary: "Read messages in a clarification round.",
    tags: ["clarifications", "messages"],
    parameters: [ClarificationRoundIdPathParameter],
    querystring: GetClarificationRoundMessagesRequestSchema,
    responses: {
      200: { description: "Clarification round message window.", schema: MessageWindowSchema },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/clarifications/rounds/{round_id}/messages`,
    summary: "Append a clarification round message.",
    tags: ["clarifications", "messages", "commands"],
    parameters: [ClarificationRoundIdPathParameter],
    requestBody: SendClarificationRoundMessageBodySchema,
    responses: {
      200: {
        description: "Clarification message command disposition.",
        schema: SendClarificationRoundMessageResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/clarifications/rounds/{round_id}/submit`,
    summary: "Submit a clarification round.",
    tags: ["clarifications", "commands"],
    parameters: [ClarificationRoundIdPathParameter],
    requestBody: SubmitClarificationRoundBodySchema,
    responses: {
      200: {
        description: "Clarification submit command disposition.",
        schema: SubmitClarificationRoundResponseSchema,
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
