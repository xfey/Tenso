import type { HostProjectStore } from "../../../store/index.js";
import { getProjectUserSkillsRoot } from "../../../skills/index.js";
import type { HostProjectApiRouteOptions } from "./project-api.js";
import type { AgentContextTokenRegistry } from "./agent-context-auth.js";
import type { ExternalReferenceAccess } from "../../../reference-access/service.js";
import { AgentContextBadRequestError } from "./agent-context-errors.js";

export const AGENT_CONTEXT_BASE_PATH = "/internal/agent-context" as const;

export const MESSAGE_LIMIT_DEFAULT = 100;
export const MESSAGE_LIMIT_MAX = 100;
export const MESSAGE_BODY_MAX_CHARS = 6_000;
export const PROJECT_DOC_FILE_DEFAULT_MAX_BYTES = 262_144;
export const PROJECT_DOC_FILE_MAX_BYTES = 524_288;
export const SCRATCHPAD_TOPIC_MAX_CHARS = 500;
export const SCRATCHPAD_BACKGROUND_MAX_CHARS = 8_000;
export const SCRATCHPAD_ARRAY_ITEM_MAX_CHARS = 2_000;
export const SCRATCHPAD_ARRAY_MAX_ITEMS = 50;
export const WORKLIST_LIMIT_DEFAULT = 100;
export const WORKLIST_LIMIT_MAX = 200;
export const WORKLIST_TITLE_MAX_CHARS = 500;
export const WORKLIST_SUMMARY_MAX_CHARS = 2_000;
export const TASK_CONTRACT_ITEM_MAX_CHARS = 2_000;
export const TASK_RESULT_SUMMARY_MAX_CHARS = 4_000;
export const REFERENCES_LIMIT_DEFAULT = 100;
export const REFERENCES_LIMIT_MAX = 500;
export const REFERENCE_FILE_DEFAULT_MAX_BYTES = 262_144;
export const REFERENCE_FILE_MAX_BYTES = 524_288;
export const USER_SKILLS_LIMIT_DEFAULT = 100;
export const USER_SKILLS_LIMIT_MAX = 500;
export const USER_SKILL_MD_DEFAULT_MAX_CHARS = 20_000;
export const USER_SKILL_MD_MAX_CHARS = 100_000;

export type AgentContextRouteOptions = Pick<
  HostProjectApiRouteOptions,
  "project" | "store" | "workspaceOps" | "tuttiHome" | "now"
> & {
  tokenRegistry: AgentContextTokenRegistry;
  externalReferences?: ExternalReferenceAccess;
};

export function requireProjectStore(options: AgentContextRouteOptions): HostProjectStore {
  if (options.store === undefined) {
    throw new AgentContextBadRequestError("Project store is unavailable");
  }

  return options.store;
}

export function requireWorkspaceRoot(options: AgentContextRouteOptions): string {
  if (options.workspaceOps === undefined) {
    throw new AgentContextBadRequestError("Workspace viewer is unavailable");
  }

  return options.workspaceOps.workspaceRoot;
}

export function requireTuttiHome(options: AgentContextRouteOptions): string {
  if (options.tuttiHome === undefined) {
    throw new AgentContextBadRequestError("User skills are unavailable");
  }

  return options.tuttiHome;
}

export function requireProjectUserSkillsRoot(options: AgentContextRouteOptions): string {
  return getProjectUserSkillsRoot(requireTuttiHome(options), options.project.project_id);
}
