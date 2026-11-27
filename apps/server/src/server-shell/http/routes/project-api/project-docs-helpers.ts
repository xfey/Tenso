import type {
  GetProjectDocsResponse,
  InitializeProjectDocsResult,
  QueryInvalidationHint,
} from "@tutti/shared/schemas/api";

import { readProjectDocsResponse as readProjectDocsWorkspaceResponse } from "../../../../project-docs/context.js";

export function projectDocsChangedInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "viewer" }, { kind: "workspace" }, { kind: "bootstrap" }];
}

export function projectDocsProcedureInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "execution_status" }, { kind: "bootstrap" }];
}

export function readProjectDocsResponse(options: {
  workspaceRoot: string;
  now?: () => Date;
}): GetProjectDocsResponse {
  return readProjectDocsWorkspaceResponse({
    workspaceRoot: options.workspaceRoot,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

export function initializeProjectDocsCreatedPaths(
  result: InitializeProjectDocsResult | undefined,
): string[] {
  return result !== undefined && "created_paths" in result ? result.created_paths : [];
}
