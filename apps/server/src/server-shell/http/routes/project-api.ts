import { registerConnectorRoutes } from "./project-api/connectors-routes.js";
import type { FastifyInstance } from "fastify";

import { WorkspaceEventBus } from "../workspace-events.js";

import { registerApprovalRoutes } from "./project-api/approval-routes.js";
import { registerArtifactsRoutes } from "./project-api/artifacts-routes.js";
import { registerClarificationRoutes } from "./project-api/clarification-routes.js";
import { registerExecutionRoutes } from "./project-api/execution-routes.js";
import { registerMessagesRoutes } from "./project-api/messages-routes.js";
import { registerProjectDocsRoutes } from "./project-api/project-docs-routes.js";
import { registerProjectTimelineRoutes } from "./project-api/project-timeline-routes.js";
import { registerReadStateRoutes } from "./project-api/read-state-routes.js";
import { registerReferenceFilesRoutes } from "./project-api/reference-files-routes.js";
import { registerSkillRoutes } from "./project-api/skills-routes.js";
import { registerSystemRoutes } from "./project-api/system-routes.js";
import type { HostProjectApiRouteOptions } from "./project-api/types.js";
import { registerViewerRoutes } from "./project-api/viewer-routes.js";
import { registerWorkflowRoutes } from "./project-api/workflow-routes.js";

export { HOST_PROJECT_API_BASE_PATH, HOST_MAINLINE_BRANCH } from "./project-api/constants.js";
export {
  HOST_PROJECT_OPENAPI_ROUTES,
  buildHostProjectOpenApiDocument,
} from "./project-api/openapi.js";
export { readHostRepoProjection } from "./project-api/repo-projection.js";
export type {
  HostProjectApiCapabilities,
  HostProjectApiRouteOptions,
  HostProviderConfigProjection,
  HostProviderModelService,
  HostRepoProjection,
  HostSessionProjection,
  HostWorkspaceProjection,
  HostWorkspaceRelayState,
} from "./project-api/types.js";

export function registerHostProjectApiRoutes(
  app: FastifyInstance,
  options: HostProjectApiRouteOptions,
): void {
  const workspaceEvents =
    options.events ?? new WorkspaceEventBus(options.now === undefined ? {} : { now: options.now });

  registerSystemRoutes(app, { options, workspaceEvents });

  registerProjectTimelineRoutes(app, options);

  registerProjectDocsRoutes(app, { options, workspaceEvents });

  registerViewerRoutes(app, options);

  registerReferenceFilesRoutes(app, { options, workspaceEvents });

  registerSkillRoutes(app, { options, workspaceEvents });
  registerConnectorRoutes(app, options);

  const artifactPreviewManager = registerArtifactsRoutes(app, { options, workspaceEvents });

  registerMessagesRoutes(app, { options, workspaceEvents, artifactPreviewManager });

  registerWorkflowRoutes(app, options);

  registerReadStateRoutes(app, { options, workspaceEvents });

  registerClarificationRoutes(app, options);

  registerApprovalRoutes(app, options);

  registerExecutionRoutes(app, options);
}
