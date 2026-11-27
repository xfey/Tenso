import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { WorkspaceOpsError } from "./errors.js";
import { runGit, runGitRaw, runGitText, tryGitText } from "./git.js";

export const REFERENCE_CACHE_PATH = "docs/reference/.tutti-cache";
const CONFIG_KEY = "tutti.reference-cache-path";

function reject(): never {
  throw new WorkspaceOpsError("conflict", "Reference cache isolation is unavailable", {
    reason_code: "reference_cache_unsafe",
  });
}

/** Only the exact managed namespace is eligible. Never adopt an existing directory. */
export function initializeReferenceCacheDirectory(workspaceRoot: string): string {
  const root = realpathSync(workspaceRoot);
  const configured = tryGitText(["config", "--local", "--get", CONFIG_KEY], root);
  if (configured !== null && configured !== REFERENCE_CACHE_PATH) reject();
  let current = root;
  for (const part of REFERENCE_CACHE_PATH.split("/")) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat !== undefined) {
      if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
      if (current === join(root, REFERENCE_CACHE_PATH) && configured === null) reject();
    }
  }
  if (runGitText(["ls-files", "--", REFERENCE_CACHE_PATH], root) !== "") reject();

  // Git-local exclusion preserves the project's own .gitignore and unrelated index state.
  const gitPath = runGitText(["rev-parse", "--git-path", "info/exclude"], root);
  const exclude = isAbsolute(gitPath) ? gitPath : resolve(root, gitPath);
  const gitDirectory = realpathSync(dirname(dirname(exclude)));
  const info = join(gitDirectory, "info");
  const infoStat = lstatSync(info, { throwIfNoEntry: false });
  if (infoStat !== undefined && (!infoStat.isDirectory() || infoStat.isSymbolicLink())) reject();
  mkdirSync(info, { recursive: true });
  const excludeStat = lstatSync(exclude, { throwIfNoEntry: false });
  if (excludeStat !== undefined && (!excludeStat.isFile() || excludeStat.isSymbolicLink()))
    reject();
  const previous = excludeStat === undefined ? "" : readFileSync(exclude, "utf8");
  const rule = `/${REFERENCE_CACHE_PATH}/`;
  if (!previous.split(/\r?\n/u).includes(rule)) {
    writeFileSync(exclude, `${previous}${previous.endsWith("\n") ? "" : "\n"}${rule}\n`, {
      flag: excludeStat === undefined ? "wx" : "w",
      mode: 0o600,
    });
  }
  runGit(["config", "--local", CONFIG_KEY, REFERENCE_CACHE_PATH], root);
  assertReferenceCacheIsolation(root);
  mkdirSync(join(root, REFERENCE_CACHE_PATH), { recursive: true, mode: 0o700 });
  return join(root, REFERENCE_CACHE_PATH);
}

/** Fail closed on force-added cache or ignore drift; never unstage or delete user changes. */
export function assertReferenceCacheIsolation(workspaceRoot: string, required = false): void {
  const configured = tryGitText(["config", "--local", "--get", CONFIG_KEY], workspaceRoot);
  if (configured === null) {
    if (required || lstatSync(join(workspaceRoot, REFERENCE_CACHE_PATH), { throwIfNoEntry: false }))
      reject();
    return;
  }
  if (configured !== REFERENCE_CACHE_PATH) reject();
  if (runGitText(["ls-files", "--", REFERENCE_CACHE_PATH], workspaceRoot) !== "") reject();
  const ignored = runGitRaw(
    ["check-ignore", "--no-index", "-q", `${REFERENCE_CACHE_PATH}/isolation-probe`],
    workspaceRoot,
  );
  if (ignored.status !== 0) reject();
  let current = realpathSync(workspaceRoot);
  for (const part of REFERENCE_CACHE_PATH.split("/")) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat !== undefined && (!stat.isDirectory() || stat.isSymbolicLink())) reject();
  }
}
