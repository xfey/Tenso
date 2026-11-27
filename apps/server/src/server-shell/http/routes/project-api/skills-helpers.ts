import type { QueryInvalidationHint } from "@tutti/shared/schemas/api";

import { getProjectUserSkillsRoot, SkillServiceError } from "../../../../skills/index.js";

import {
  HostProjectBadRequestError,
  HostProjectNotFoundError,
  HostProjectStoreUnavailableError,
  HostProjectValidationError,
} from "./errors.js";
import type { HostProjectApiRouteOptions } from "./types.js";

class HostSkillReadLimitError extends Error {
  readonly statusCode = 413;
  readonly code = "skill_read_limit_exceeded";
  constructor() {
    super("Skill read exceeds the supported limit");
  }
}

export function skillsChangedInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "skills" }, { kind: "read_state" }, { kind: "bootstrap" }];
}

export function requireTuttiHome(options: HostProjectApiRouteOptions): string {
  if (options.tuttiHome === undefined) {
    throw new HostProjectStoreUnavailableError();
  }

  return options.tuttiHome;
}

export function requireProjectUserSkillsRoot(options: HostProjectApiRouteOptions): string {
  return getProjectUserSkillsRoot(requireTuttiHome(options), options.project.project_id);
}

function toHostProjectSkillError(error: SkillServiceError): Error {
  switch (error.code) {
    case "skill_state_changed":
    case "skill_locally_modified":
    case "skill_catalog_changed":
      return Object.assign(new Error(error.code), { statusCode: 409, code: error.code });
    case "invalid_skill_name":
      return new HostProjectBadRequestError(error.message);
    case "skill_not_found":
      return new HostProjectNotFoundError(error.message);
    case "invalid_zip":
      return new HostProjectBadRequestError(error.message);
    case "validation_failed":
      return new HostProjectValidationError(error.message);
    case "filesystem_error":
      return new HostProjectStoreUnavailableError();
    case "read_limit_exceeded":
      return new HostSkillReadLimitError();
  }
}

export async function withAsyncSkillServiceErrorMapping<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof SkillServiceError) {
      throw toHostProjectSkillError(error);
    }
    throw error;
  }
}

export function withSkillServiceErrorMapping<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof SkillServiceError) {
      throw toHostProjectSkillError(error);
    }
    throw error;
  }
}
