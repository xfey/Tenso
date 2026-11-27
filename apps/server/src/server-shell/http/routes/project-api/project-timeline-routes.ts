import type { FastifyInstance } from "fastify";

import { ProjectTimelineResponseSchema } from "./schemas.js";
import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { requireHostProjectSession } from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";
import { readProjectTimelineProjection } from "./project-timeline-projection.js";

export function registerProjectTimelineRoutes(
  app: FastifyInstance,
  options: HostProjectApiRouteOptions,
): void {
  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/project-timeline`,
    {
      schema: {
        response: {
          200: ProjectTimelineResponseSchema,
        },
      },
    },
    (request) => {
      requireHostProjectSession(request, options);
      return readProjectTimelineProjection({
        ...(options.store === undefined ? {} : { db: options.store.db }),
        ...(options.workspaceOps === undefined
          ? {}
          : { workspaceRoot: options.workspaceOps.workspaceRoot }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
    },
  );
}
