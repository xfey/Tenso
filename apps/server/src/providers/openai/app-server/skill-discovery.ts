import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { isRecord } from "./runtime-helpers.js";
import { CodexAppServerSkillSelectionError, type CodexAppServerSkillInput } from "./skills.js";

// Use the pinned binary's protocol, not fields accepted only by a newer client.
// Extra roots are process-local; each invocation owns its app-server process.
export async function discoverCodexAppServerSkills(options: {
  client: { request: (method: string, params: unknown, timeoutMs: number) => Promise<unknown> };
  cwd: string;
  skills: CodexAppServerSkillInput[];
  requestTimeoutMs: number;
}): Promise<void> {
  if (options.skills.length === 0) return;
  try {
    const cwd = realpathSync(options.cwd);
    await options.client.request(
      "skills/extraRoots/set",
      { extraRoots: [...new Set(options.skills.map((skill) => dirname(skill.path)))] },
      options.requestTimeoutMs,
    );
    const response = await options.client.request(
      "skills/list",
      { cwds: [cwd], forceReload: true },
      options.requestTimeoutMs,
    );
    const entry: unknown =
      isRecord(response) && Array.isArray(response.data)
        ? response.data.find((entry: unknown) => isRecord(entry) && entry.cwd === cwd)
        : undefined;
    const discovered: unknown[] =
      isRecord(entry) && Array.isArray(entry.skills) ? entry.skills : [];
    if (
      !options.skills.every((skill) =>
        discovered.some(
          (candidate) =>
            isRecord(candidate) &&
            candidate.name === skill.name &&
            candidate.path === skill.path &&
            candidate.enabled === true,
        ),
      )
    )
      throw new Error("Selected skill was not discovered");
  } catch {
    // No discovered paths, parser errors or arbitrary RPC error bodies in diagnostics.
    throw new CodexAppServerSkillSelectionError(
      "skill_discovery_failed",
      "Codex app-server could not discover the selected skills.",
    );
  }
}
