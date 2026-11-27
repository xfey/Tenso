import {
  ApiErrorResponseSchema,
  GetConnectorsResponseSchema,
  SetConnectorBodySchema,
  SetConnectorResponseSchema,
  createBrowserFacingOpenApiDocument,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { HOST_PROJECT_APPROVAL_OPENAPI_ROUTES } from "./openapi-approval-routes.js";
import { HOST_PROJECT_ARTIFACTS_OPENAPI_ROUTES } from "./openapi-artifacts-routes.js";
import { HOST_PROJECT_COLLABORATION_OPENAPI_ROUTES } from "./openapi-collaboration-routes.js";
import { HOST_PROJECT_DIAGNOSTIC_OPENAPI_ROUTES } from "./openapi-diagnostic-routes.js";
import { HOST_PROJECT_EXECUTION_OPENAPI_ROUTES } from "./openapi-execution-routes.js";
import { HOST_PROJECT_SKILLS_OPENAPI_ROUTES } from "./openapi-skills-routes.js";
import { HOST_PROJECT_TIMELINE_OPENAPI_ROUTES } from "./openapi-timeline-routes.js";
import { HOST_PROJECT_VIEWER_OPENAPI_ROUTES } from "./openapi-viewer-routes.js";
import { HOST_PROJECT_WORKSPACE_OPENAPI_ROUTES } from "./openapi-workspace-routes.js";

export const HOST_PROJECT_OPENAPI_ROUTES = [
  {
    method: "get",
    path: "/api/v1/connectors",
    summary: "List official project connectors.",
    tags: ["connectors"],
    responses: {
      200: { description: "Official connector settings.", schema: GetConnectorsResponseSchema },
    },
  },
  {
    method: "post",
    path: "/api/v1/connectors/set",
    summary: "Owner sets official connector enablement.",
    tags: ["connectors", "commands"],
    requestBody: SetConnectorBodySchema,
    responses: {
      200: { description: "Enablement disposition.", schema: SetConnectorResponseSchema },
    },
  },
  ...HOST_PROJECT_DIAGNOSTIC_OPENAPI_ROUTES,
  ...HOST_PROJECT_VIEWER_OPENAPI_ROUTES,
  ...HOST_PROJECT_SKILLS_OPENAPI_ROUTES,
  ...HOST_PROJECT_ARTIFACTS_OPENAPI_ROUTES,
  ...HOST_PROJECT_COLLABORATION_OPENAPI_ROUTES,
  ...HOST_PROJECT_APPROVAL_OPENAPI_ROUTES,
  ...HOST_PROJECT_EXECUTION_OPENAPI_ROUTES,
  ...HOST_PROJECT_TIMELINE_OPENAPI_ROUTES,
  ...HOST_PROJECT_WORKSPACE_OPENAPI_ROUTES,
] satisfies readonly BrowserFacingOpenApiRoute[];

export function buildHostProjectOpenApiDocument(): Record<string, unknown> {
  return createBrowserFacingOpenApiDocument({
    title: "Tenso Host Project API",
    version: "0.0.0",
    routes: HOST_PROJECT_OPENAPI_ROUTES,
    errorSchema: ApiErrorResponseSchema,
  });
}
