import type { FastifyInstance } from "fastify";

import { registerAgentContextMessageRoutes } from "./agent-context-messages-routes.js";
import { registerAgentContextProjectDocRoutes } from "./agent-context-project-doc-routes.js";
import { registerAgentContextReferenceRoutes } from "./agent-context-reference-routes.js";
import { registerAgentContextExternalReferenceRoutes } from "./agent-context-external-reference-routes.js";
import { registerAgentContextSkillRoutes } from "./agent-context-skills-routes.js";
import { AGENT_CONTEXT_BASE_PATH, type AgentContextRouteOptions } from "./agent-context-shared.js";
import { registerAgentContextWorkspaceRoutes } from "./agent-context-workspace-routes.js";

export {
  DEFAULT_AGENT_CONTEXT_TOKEN_TTL_MS,
  AgentContextTokenRegistry,
} from "./agent-context-auth.js";
export type { AgentContextTokenRecord } from "./agent-context-auth.js";
export { AGENT_CONTEXT_BASE_PATH };
export type { AgentContextRouteOptions };

export function registerAgentContextRoutes(
  app: FastifyInstance,
  options: AgentContextRouteOptions,
): void {
  registerAgentContextMessageRoutes(app, options);
  registerAgentContextProjectDocRoutes(app, options);
  registerAgentContextWorkspaceRoutes(app, options);
  registerAgentContextReferenceRoutes(app, options);
  registerAgentContextExternalReferenceRoutes(app, options);
  registerAgentContextSkillRoutes(app, options);
}
