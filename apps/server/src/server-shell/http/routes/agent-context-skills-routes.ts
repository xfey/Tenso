import type { FastifyInstance, FastifyRequest } from "fastify";
import { redactText } from "@tutti/shared/utils";

import { listUserSkills, readUserSkill, SkillServiceError } from "../../../skills/index.js";
import { authorizeAgentContextRequest } from "./agent-context-auth.js";
import { AgentContextBadRequestError } from "./agent-context-errors.js";
import { boundedLimit, pageByOffset, queryString, truncateText } from "./agent-context-query.js";
import {
  AGENT_CONTEXT_BASE_PATH,
  USER_SKILLS_LIMIT_DEFAULT,
  USER_SKILLS_LIMIT_MAX,
  USER_SKILL_MD_DEFAULT_MAX_CHARS,
  USER_SKILL_MD_MAX_CHARS,
  type AgentContextRouteOptions,
  requireProjectUserSkillsRoot,
} from "./agent-context-shared.js";

function skillUnavailable(input: {
  skillName: string;
  reason: "not_found" | "invalid" | "unavailable";
}) {
  return {
    kind: "unavailable" as const,
    skill_name: input.skillName,
    reason: input.reason,
  };
}

function handleSkillReadError(error: unknown, skillName: string) {
  if (!(error instanceof SkillServiceError)) {
    throw error;
  }

  switch (error.code) {
    case "invalid_skill_name":
      throw new AgentContextBadRequestError("Skill name is invalid");
    case "skill_not_found":
      return skillUnavailable({ skillName, reason: "not_found" });
    case "validation_failed":
      return skillUnavailable({ skillName, reason: "invalid" });
    case "filesystem_error":
    case "read_limit_exceeded":
      return skillUnavailable({ skillName, reason: "unavailable" });
    case "invalid_zip":
      return skillUnavailable({ skillName, reason: "invalid" });
  }
  throw error;
}

export function registerAgentContextSkillRoutes(
  app: FastifyInstance,
  options: AgentContextRouteOptions,
): void {
  app.get(
    `${AGENT_CONTEXT_BASE_PATH}/skills`,
    (
      request: FastifyRequest<{
        Querystring: Record<string, unknown>;
      }>,
    ) => {
      authorizeAgentContextRequest(request, options, "skills:list");
      const limit = boundedLimit(request.query.limit, {
        default: USER_SKILLS_LIMIT_DEFAULT,
        max: USER_SKILLS_LIMIT_MAX,
      });
      const cursor = queryString(request.query.cursor);
      const page = pageByOffset(listUserSkills(requireProjectUserSkillsRoot(options)), {
        endpoint: "skills",
        ...(cursor === undefined ? {} : { cursor }),
        limit,
      });

      return {
        items: page.items,
        page: {
          ...(page.page.next_cursor === undefined ? {} : { next_cursor: page.page.next_cursor }),
          limit: page.page.limit,
          has_more: page.page.has_more,
        },
      };
    },
  );

  app.get(
    `${AGENT_CONTEXT_BASE_PATH}/skills/:skillName`,
    (
      request: FastifyRequest<{
        Params: { skillName: string };
        Querystring: Record<string, unknown>;
      }>,
    ) => {
      authorizeAgentContextRequest(request, options, "skills:read");
      const maxChars = boundedLimit(request.query.max_chars, {
        default: USER_SKILL_MD_DEFAULT_MAX_CHARS,
        max: USER_SKILL_MD_MAX_CHARS,
      });
      const skillName = request.params.skillName;

      try {
        const skill = readUserSkill(requireProjectUserSkillsRoot(options), skillName);
        const skillMd = truncateText(redactText(skill.skill_md), maxChars);
        return {
          kind: "skill" as const,
          skill: {
            name: skill.name,
            description: skill.description,
            ...(skill.short_description === undefined
              ? {}
              : { short_description: skill.short_description }),
            enabled: skill.enabled,
            source: skill.source,
            ...(skill.updated_at === undefined ? {} : { updated_at: skill.updated_at }),
          },
          skill_md: skillMd.text,
          skill_md_truncated: skillMd.truncated,
        };
      } catch (error) {
        return handleSkillReadError(error, skillName);
      }
    },
  );
}
