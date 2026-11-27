import { WORKSPACE_OPS_MAINLINE_BRANCH } from "./constants.js";
import { WorkspaceOpsError } from "./errors.js";
import { tryGitText } from "./git.js";
import { readViewerSnapshot } from "./viewer.js";

export function requireMainlineBranch(workspaceRoot: string): void {
  readViewerSnapshot({ workspaceRoot });
  const currentBranch = tryGitText(["branch", "--show-current"], workspaceRoot);
  if (currentBranch !== WORKSPACE_OPS_MAINLINE_BRANCH) {
    throw new WorkspaceOpsError(
      "conflict",
      "Mainline write requires the mainline branch to be checked out",
    );
  }
}
