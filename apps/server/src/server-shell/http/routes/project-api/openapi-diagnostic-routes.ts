import type { BrowserFacingOpenApiRoute } from "@tutti/shared/schemas/api";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { OpenApiDocumentProjectionSchema } from "./schemas.js";

export const HOST_PROJECT_DIAGNOSTIC_OPENAPI_ROUTES = [
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/openapi.json`,
    summary: "Return the browser-facing Host Project API OpenAPI diagnostic document.",
    tags: ["diagnostics"],
    responses: {
      200: {
        description: "OpenAPI diagnostic document.",
        schema: OpenApiDocumentProjectionSchema,
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
