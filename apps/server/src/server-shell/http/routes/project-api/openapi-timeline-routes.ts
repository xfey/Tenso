import {
  ProjectTimelineResponseSchema,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";

export const HOST_PROJECT_TIMELINE_OPENAPI_ROUTES = [
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/project-timeline`,
    summary: "Read project timeline and token usage overview.",
    tags: ["timeline"],
    responses: {
      200: {
        description: "Project timeline projection.",
        schema: ProjectTimelineResponseSchema,
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
