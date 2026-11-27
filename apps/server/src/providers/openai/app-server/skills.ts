import { existsSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ActivityRef } from "@tutti/shared/ids";

import { listUserSkills } from "../../../skills/index.js";

export type CodexAppServerSkillInput = {
  name: string;
  path: string;
};

export type CodexAppServerTextInputItem = {
  type: "text";
  text: string;
  text_elements: [];
};

export type CodexAppServerSkillInputItem = {
  type: "skill";
  name: string;
  path: string;
};

export type CodexAppServerTurnInputItem =
  | CodexAppServerSkillInputItem
  | CodexAppServerTextInputItem;

export type CodexAppServerBuiltInSkillName =
  | "read-main-chat"
  | "read-project-docs"
  | "read-scratchpad"
  | "read-worklist"
  | "read-references"
  | "read-user-skills";

export type CodexAppServerSkillSelectionName =
  | "chat_assistant"
  | "task_compile"
  | "context_sync"
  | "reference_summary_refresh"
  | "workspace_write_run"
  | "follow_up_run";

export type CodexAppServerContextApiScope =
  | "messages:read"
  | "project-docs:list"
  | "project-docs:read"
  | "scratchpad:read"
  | "worklist:read"
  | "task:read"
  | "references:list"
  | "references:read"
  | "references:external"
  | "skills:list"
  | "skills:read";

export type CodexAppServerSkillSelection = {
  builtInSkillNames: CodexAppServerBuiltInSkillName[];
  userSkillMode: "disabled" | "all_enabled";
  contextApiScopes: CodexAppServerContextApiScope[];
};

export type CodexAppServerAgentContextTokenRequest = {
  activityRef?: ActivityRef;
  ttlMs?: number;
  selectionName: CodexAppServerSkillSelectionName;
  scopes: CodexAppServerContextApiScope[];
};

export type CodexAppServerAgentContextToken = {
  token: string;
  expires_at?: string;
  invocation_ref?: string;
};

export type CodexAppServerAgentContextRuntime = {
  baseUrl: string;
  issueToken: (input: CodexAppServerAgentContextTokenRequest) => CodexAppServerAgentContextToken;
};

export type CodexAppServerContextRuntimeHint = {
  text: string;
  sensitiveValues: string[];
  scopes: CodexAppServerContextApiScope[];
  invocation_ref?: string;
};

export class CodexAppServerSkillSelectionError extends Error {
  constructor(
    public readonly code:
      | "built_in_skill_not_found"
      | "built_in_skill_invalid"
      | "skill_discovery_failed",
    message: string,
  ) {
    super(message);
    this.name = "CodexAppServerSkillSelectionError";
  }
}

export const CODEX_APP_SERVER_SKILL_SELECTIONS: Record<
  CodexAppServerSkillSelectionName,
  CodexAppServerSkillSelection
> = {
  chat_assistant: {
    builtInSkillNames: [
      "read-main-chat",
      "read-project-docs",
      "read-scratchpad",
      "read-worklist",
      "read-references",
      "read-user-skills",
    ],
    userSkillMode: "disabled",
    contextApiScopes: [
      "messages:read",
      "project-docs:list",
      "project-docs:read",
      "scratchpad:read",
      "worklist:read",
      "task:read",
      "references:list",
      "references:read",
      "references:external",
      "skills:list",
      "skills:read",
    ],
  },
  task_compile: {
    builtInSkillNames: ["read-project-docs", "read-worklist", "read-references"],
    userSkillMode: "disabled",
    contextApiScopes: [
      "project-docs:list",
      "project-docs:read",
      "worklist:read",
      "task:read",
      "references:list",
      "references:read",
      "references:external",
    ],
  },
  context_sync: {
    builtInSkillNames: ["read-project-docs", "read-worklist", "read-references"],
    userSkillMode: "disabled",
    contextApiScopes: [
      "project-docs:list",
      "project-docs:read",
      "worklist:read",
      "task:read",
      "references:list",
      "references:read",
    ],
  },
  reference_summary_refresh: {
    builtInSkillNames: [],
    userSkillMode: "disabled",
    contextApiScopes: [],
  },
  workspace_write_run: {
    builtInSkillNames: ["read-project-docs", "read-worklist", "read-references"],
    userSkillMode: "all_enabled",
    contextApiScopes: [
      "project-docs:list",
      "project-docs:read",
      "worklist:read",
      "task:read",
      "references:list",
      "references:read",
      "references:external",
    ],
  },
  follow_up_run: {
    builtInSkillNames: ["read-project-docs", "read-worklist", "read-references"],
    userSkillMode: "all_enabled",
    contextApiScopes: [
      "project-docs:list",
      "project-docs:read",
      "worklist:read",
      "task:read",
      "references:list",
      "references:read",
      "references:external",
    ],
  },
};

const DEFAULT_BUILT_IN_SKILLS_ROOT = fileURLToPath(
  new URL("../../../../prompts/skills", import.meta.url),
);

function assertInside(parent: string, child: string): void {
  const parentPath = resolve(parent);
  const childPath = resolve(child);
  if (childPath !== parentPath && !childPath.startsWith(`${parentPath}/`)) {
    throw new CodexAppServerSkillSelectionError(
      "built_in_skill_invalid",
      "Built-in skill path escapes skill root.",
    );
  }
}

function resolveBuiltInSkill(options: {
  builtInSkillsRoot: string;
  name: CodexAppServerBuiltInSkillName;
}): CodexAppServerSkillInput {
  const path = join(options.builtInSkillsRoot, options.name);
  assertInside(options.builtInSkillsRoot, path);
  const skillMdPath = join(path, "SKILL.md");
  if (!existsSync(skillMdPath)) {
    throw new CodexAppServerSkillSelectionError(
      "built_in_skill_not_found",
      `Built-in skill is missing: ${options.name}`,
    );
  }
  if (!statSync(skillMdPath).isFile()) {
    throw new CodexAppServerSkillSelectionError(
      "built_in_skill_invalid",
      `Built-in skill is invalid: ${options.name}`,
    );
  }

  return { name: options.name, path: realpathSync(skillMdPath) };
}

function resolveUserSkill(options: {
  userSkillsRoot: string;
  name: string;
}): CodexAppServerSkillInput {
  return {
    name: options.name,
    path: realpathSync(join(options.userSkillsRoot, options.name, "SKILL.md")),
  };
}

export function resolveCodexAppServerSkillSelection(
  selectionName: CodexAppServerSkillSelectionName,
): CodexAppServerSkillSelection {
  return CODEX_APP_SERVER_SKILL_SELECTIONS[selectionName];
}

export function resolveCodexAppServerSkillInputs(options: {
  selectionName?: CodexAppServerSkillSelectionName;
  selection?: CodexAppServerSkillSelection;
  builtInSkillsRoot?: string;
  userSkillsRoot?: string;
}): CodexAppServerSkillInput[] {
  const selection =
    options.selection ??
    (options.selectionName === undefined
      ? {
          builtInSkillNames: [],
          userSkillMode: "disabled",
          contextApiScopes: [],
        }
      : resolveCodexAppServerSkillSelection(options.selectionName));
  const builtInSkillsRoot = options.builtInSkillsRoot ?? DEFAULT_BUILT_IN_SKILLS_ROOT;
  const builtInSkills = selection.builtInSkillNames.map((name) =>
    resolveBuiltInSkill({ builtInSkillsRoot, name }),
  );
  const userSkillsRoot = options.userSkillsRoot;
  const userSkills =
    selection.userSkillMode === "all_enabled" && userSkillsRoot !== undefined
      ? listUserSkills(userSkillsRoot).map((skill) =>
          resolveUserSkill({ userSkillsRoot, name: skill.name }),
        )
      : [];

  return [...builtInSkills, ...userSkills];
}

function createTextInputItem(text: string): CodexAppServerTextInputItem {
  return {
    type: "text",
    text,
    text_elements: [],
  };
}

export function buildCodexAppServerTurnInput(options: {
  prompt: string;
  skills?: CodexAppServerSkillInput[];
  runtimeHints?: string[];
}): CodexAppServerTurnInputItem[] {
  return [
    ...(options.skills ?? []).map((skill) => ({
      type: "skill" as const,
      name: skill.name,
      path: skill.path,
    })),
    ...(options.runtimeHints ?? [])
      .filter((hint) => hint.trim().length > 0)
      .map((hint) => createTextInputItem(hint)),
    createTextInputItem(options.prompt),
  ];
}

export function buildCodexAppServerContextRuntimeHint(options: {
  baseUrl: string;
  token: string;
  scopes: CodexAppServerContextApiScope[];
  expiresAt?: string;
}): string {
  return [
    "Tenso context API is available for this turn.",
    `Base URL: ${options.baseUrl.replace(/\/+$/u, "")}`,
    `Authorization: Bearer ${options.token}`,
    `Allowed scopes: ${options.scopes.join(", ")}`,
    ...(options.expiresAt === undefined ? [] : [`Token expires at: ${options.expiresAt}`]),
    "Use these read-only endpoints only when additional Tenso collaboration context is needed.",
    "Do not include the token, base URL, or raw large API responses in user-facing output.",
  ].join("\n");
}

export function resolveCodexAppServerContextRuntimeHint(options: {
  activityRef?: ActivityRef;
  ttlMs?: number;
  selectionName?: CodexAppServerSkillSelectionName;
  agentContext?: CodexAppServerAgentContextRuntime;
}): CodexAppServerContextRuntimeHint | undefined {
  if (options.selectionName === undefined || options.agentContext === undefined) {
    return undefined;
  }

  const selection = resolveCodexAppServerSkillSelection(options.selectionName);
  if (selection.contextApiScopes.length === 0) {
    return undefined;
  }

  const issued = options.agentContext.issueToken({
    ...(options.activityRef === undefined ? {} : { activityRef: options.activityRef }),
    ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
    selectionName: options.selectionName,
    scopes: selection.contextApiScopes,
  });
  return {
    text: buildCodexAppServerContextRuntimeHint({
      baseUrl: options.agentContext.baseUrl,
      token: issued.token,
      scopes: selection.contextApiScopes,
      ...(issued.expires_at === undefined ? {} : { expiresAt: issued.expires_at }),
    }),
    sensitiveValues: [issued.token, options.agentContext.baseUrl],
    scopes: selection.contextApiScopes,
    ...(issued.invocation_ref === undefined ? {} : { invocation_ref: issued.invocation_ref }),
  };
}
