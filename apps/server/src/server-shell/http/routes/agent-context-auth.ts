import { randomBytes } from "node:crypto";

import type { FastifyRequest } from "fastify";
import type { ActivityRef, ProjectId } from "@tutti/shared/ids";
import { createEventRef } from "@tutti/shared/ids";

import type {
  CodexAppServerContextApiScope,
  CodexAppServerSkillSelectionName,
} from "../../../providers/openai/app-server/skills.js";

export const DEFAULT_AGENT_CONTEXT_TOKEN_TTL_MS = 30 * 60 * 1000;

export type AgentContextTokenRecord = {
  reference_invocation_ref: string;
  token: string;
  project_id: ProjectId;
  activity_ref?: ActivityRef;
  selection: CodexAppServerSkillSelectionName;
  scopes: CodexAppServerContextApiScope[];
  expires_at: string;
};

export class AgentContextTokenRegistry {
  private readonly records = new Map<string, AgentContextTokenRecord>();

  constructor(
    private readonly options: {
      now?: () => Date;
      ttlMs?: number;
      tokenFactory?: () => string;
    } = {},
  ) {}

  issueToken(input: {
    projectId: ProjectId;
    activityRef?: ActivityRef;
    selection: CodexAppServerSkillSelectionName;
    scopes: CodexAppServerContextApiScope[];
    ttlMs?: number;
  }): AgentContextTokenRecord {
    const now = this.now();
    const ttlMs = input.ttlMs ?? this.options.ttlMs ?? DEFAULT_AGENT_CONTEXT_TOKEN_TTL_MS;
    const token = this.options.tokenFactory?.() ?? `agctx_${randomBytes(32).toString("base64url")}`;
    const record: AgentContextTokenRecord = {
      reference_invocation_ref: createEventRef(),
      token,
      project_id: input.projectId,
      ...(input.activityRef === undefined ? {} : { activity_ref: input.activityRef }),
      selection: input.selection,
      scopes: [...new Set(input.scopes)],
      expires_at: new Date(now.getTime() + ttlMs).toISOString(),
    };
    this.records.set(token, record);
    return record;
  }

  validate(options: {
    token: string;
    projectId: ProjectId;
    requiredScope: CodexAppServerContextApiScope;
  }): AgentContextTokenRecord {
    const record = this.records.get(options.token);
    if (record === undefined) {
      throw new AgentContextAuthError(401, "unauthorized", "Agent context token is invalid");
    }
    if (Date.parse(record.expires_at) <= this.now().getTime()) {
      this.records.delete(options.token);
      throw new AgentContextAuthError(401, "unauthorized", "Agent context token is expired");
    }
    if (record.project_id !== options.projectId) {
      throw new AgentContextAuthError(403, "forbidden", "Agent context token is not valid here");
    }
    if (!record.scopes.includes(options.requiredScope)) {
      throw new AgentContextAuthError(403, "forbidden", "Agent context scope is not allowed");
    }

    return record;
  }

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }
}

class AgentContextAuthError extends Error {
  readonly statusCode: number;
  readonly code: "unauthorized" | "forbidden";

  constructor(statusCode: 401 | 403, code: "unauthorized" | "forbidden", message: string) {
    super(message);
    this.name = "AgentContextAuthError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function bearerToken(request: FastifyRequest): string {
  const authorization = request.headers.authorization;
  if (authorization === undefined) {
    throw new AgentContextAuthError(401, "unauthorized", "Agent context token is required");
  }
  const match = /^Bearer\s+(.+)$/iu.exec(authorization);
  if (match?.[1] === undefined || match[1].trim() === "") {
    throw new AgentContextAuthError(401, "unauthorized", "Agent context token is invalid");
  }

  return match[1].trim();
}

export function authorizeAgentContextRequest(
  request: FastifyRequest,
  options: {
    project: {
      project_id: ProjectId;
    };
    tokenRegistry: AgentContextTokenRegistry;
  },
  requiredScope: CodexAppServerContextApiScope,
): AgentContextTokenRecord {
  return options.tokenRegistry.validate({
    token: bearerToken(request),
    projectId: options.project.project_id,
    requiredScope,
  });
}
