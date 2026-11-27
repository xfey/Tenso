export type WorkspaceOpsErrorCode =
  | "bad_request"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "validation_failed"
  | "repo_snapshot_unavailable"
  | "git_failed";

export class WorkspaceOpsError extends Error {
  readonly code: WorkspaceOpsErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: WorkspaceOpsErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "WorkspaceOpsError";
    this.code = code;
    this.statusCode = workspaceOpsStatusCode(code);
    if (details !== undefined) {
      this.details = details;
    }
  }
}

function workspaceOpsStatusCode(code: WorkspaceOpsErrorCode): number {
  switch (code) {
    case "bad_request":
      return 400;
    case "forbidden":
      return 403;
    case "not_found":
      return 404;
    case "conflict":
      return 409;
    case "validation_failed":
      return 422;
    case "repo_snapshot_unavailable":
      return 409;
    case "git_failed":
      return 500;
  }
}
