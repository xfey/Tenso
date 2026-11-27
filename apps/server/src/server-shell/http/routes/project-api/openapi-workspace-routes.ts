import {
  MarkReadBodySchema,
  MarkReadResponseSchema,
  ReadStateSummaryProjectionSchema,
  UpdateProjectDescriptionBodySchema,
  UpdateProjectDescriptionResponseSchema,
  UpdateProjectDisplayNameBodySchema,
  UpdateProjectDisplayNameResponseSchema,
  GetProviderModelsResponseSchema,
  UpdateProviderDefaultModelBodySchema,
  UpdateProviderDefaultModelResponseSchema,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import {
  BootstrapResponseSchema,
  ProviderConfigProjectionSchema,
  ProviderUsageProjectionSchema,
  SessionResponseSchema,
  WorkspaceResponseSchema,
} from "./schemas.js";

export const HOST_PROJECT_WORKSPACE_OPENAPI_ROUTES = [
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/provider/config`,
    summary: "Read redacted provider configuration.",
    tags: ["provider"],
    responses: {
      200: {
        description: "Redacted provider config projection.",
        schema: ProviderConfigProjectionSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/provider/models`,
    summary: "Discover model names with the configured provider credential (owner only).",
    tags: ["provider"],
    responses: {
      200: {
        description: "Bounded provider model discovery result.",
        schema: GetProviderModelsResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/provider/default-model`,
    summary: "Validate and update the default provider model (owner only).",
    tags: ["provider"],
    requestBody: UpdateProviderDefaultModelBodySchema,
    responses: {
      200: {
        description: "Default-model update command response.",
        schema: UpdateProviderDefaultModelResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/provider/usage`,
    summary: "Read redacted provider usage totals.",
    tags: ["provider"],
    responses: {
      200: {
        description: "Provider usage total projection.",
        schema: ProviderUsageProjectionSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/session`,
    summary: "Read the current Relay-backed project session.",
    tags: ["workspace"],
    responses: {
      200: { description: "Session projection.", schema: SessionResponseSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/workspace`,
    summary: "Read workspace, repo, relay and capability summary.",
    tags: ["workspace"],
    responses: {
      200: { description: "Workspace projection.", schema: WorkspaceResponseSchema },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/workspace/project-display-name`,
    summary: "Update the current project display name.",
    tags: ["workspace"],
    requestBody: UpdateProjectDisplayNameBodySchema,
    responses: {
      200: {
        description: "Project display name update command response.",
        schema: UpdateProjectDisplayNameResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/workspace/project-description`,
    summary: "Update the current project description.",
    tags: ["workspace"],
    requestBody: UpdateProjectDescriptionBodySchema,
    responses: {
      200: {
        description: "Project description update command response.",
        schema: UpdateProjectDescriptionResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/bootstrap`,
    summary: "Read the workspace bootstrap aggregate projection.",
    tags: ["workspace"],
    responses: {
      200: { description: "Bootstrap projection.", schema: BootstrapResponseSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/read-state`,
    summary: "Read unread/read cursor summary for the current session account.",
    tags: ["workspace"],
    responses: {
      200: {
        description: "Read state summary projection.",
        schema: ReadStateSummaryProjectionSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/read-state/mark-read`,
    summary: "Mark a read-state scope as read for the current session account.",
    tags: ["workspace"],
    requestBody: MarkReadBodySchema,
    responses: {
      200: {
        description: "Mark-read command response.",
        schema: MarkReadResponseSchema,
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
