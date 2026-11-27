import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildCodexAppServerContextRuntimeHint,
  buildCodexAppServerTurnInput,
  CODEX_APP_SERVER_SKILL_SELECTIONS,
  CodexAppServerSkillSelectionError,
  resolveCodexAppServerContextRuntimeHint,
  resolveCodexAppServerSkillInputs,
} from "./skills.js";

function createSkillDirectory(root: string, name: string): void {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${name} description\n---\n\n# ${name}\n`,
    "utf8",
  );
}

describe("Codex app-server skill selection", () => {
  it("builds turn input with skill items before the prompt text", () => {
    expect(
      buildCodexAppServerTurnInput({
        prompt: "Run task",
        skills: [{ name: "read-worklist", path: "/tmp/skills/read-worklist/SKILL.md" }],
        runtimeHints: ["Context API hint"],
      }),
    ).toEqual([
      { type: "skill", name: "read-worklist", path: "/tmp/skills/read-worklist/SKILL.md" },
      { type: "text", text: "Context API hint", text_elements: [] },
      { type: "text", text: "Run task", text_elements: [] },
    ]);
  });

  it("builds context runtime hints from selection scopes", () => {
    const issued: Array<{
      selectionName: string;
      scopes: string[];
    }> = [];
    const hint = resolveCodexAppServerContextRuntimeHint({
      selectionName: "context_sync",
      agentContext: {
        baseUrl: "http://127.0.0.1:4371/internal/agent-context/",
        issueToken: (input) => {
          issued.push(input);
          return { token: "agctx_test_token", expires_at: "2026-06-01T10:30:00.000Z" };
        },
      },
    });

    expect(issued).toEqual([
      {
        selectionName: "context_sync",
        scopes: [
          "project-docs:list",
          "project-docs:read",
          "worklist:read",
          "task:read",
          "references:list",
          "references:read",
        ],
      },
    ]);
    expect(hint?.text).toContain("Base URL: http://127.0.0.1:4371/internal/agent-context");
    expect(hint?.text).toContain("Authorization: Bearer agctx_test_token");
    expect(hint?.text).toContain(
      "Allowed scopes: project-docs:list, project-docs:read, worklist:read, task:read, references:list, references:read",
    );
    expect(hint?.sensitiveValues).toEqual([
      "agctx_test_token",
      "http://127.0.0.1:4371/internal/agent-context/",
    ]);

    expect(
      buildCodexAppServerContextRuntimeHint({
        baseUrl: "http://127.0.0.1:4371/internal/agent-context",
        token: "agctx_token",
        scopes: ["task:read"],
      }),
    ).not.toContain("Token expires at:");
  });

  it("resolves built-in and user skills for workspace-write selections", () => {
    const root = join(tmpdir(), `tutti-skill-selection-${process.pid}-${Date.now()}`);
    const builtInRoot = join(root, "built-in");
    const userSkillsRoot = join(root, "project-skills");
    try {
      createSkillDirectory(builtInRoot, "read-project-docs");
      createSkillDirectory(builtInRoot, "read-worklist");
      createSkillDirectory(builtInRoot, "read-references");
      createSkillDirectory(userSkillsRoot, "review-helper");

      const skills = resolveCodexAppServerSkillInputs({
        selectionName: "workspace_write_run",
        builtInSkillsRoot: builtInRoot,
        userSkillsRoot,
      });

      expect(skills).toEqual([
        {
          name: "read-project-docs",
          path: realpathSync(join(builtInRoot, "read-project-docs", "SKILL.md")),
        },
        {
          name: "read-worklist",
          path: realpathSync(join(builtInRoot, "read-worklist", "SKILL.md")),
        },
        {
          name: "read-references",
          path: realpathSync(join(builtInRoot, "read-references", "SKILL.md")),
        },
        {
          name: "review-helper",
          path: realpathSync(join(userSkillsRoot, "review-helper", "SKILL.md")),
        },
      ]);
      expect(CODEX_APP_SERVER_SKILL_SELECTIONS.workspace_write_run.userSkillMode).toBe(
        "all_enabled",
      );
      expect(CODEX_APP_SERVER_SKILL_SELECTIONS.workspace_write_run.contextApiScopes).toEqual([
        "project-docs:list",
        "project-docs:read",
        "worklist:read",
        "task:read",
        "references:list",
        "references:read",
        "references:external",
      ]);
      expect(
        resolveCodexAppServerSkillInputs({
          selectionName: "follow_up_run",
          builtInSkillsRoot: builtInRoot,
          userSkillsRoot,
        }),
      ).toEqual([
        {
          name: "read-project-docs",
          path: realpathSync(join(builtInRoot, "read-project-docs", "SKILL.md")),
        },
        {
          name: "read-worklist",
          path: realpathSync(join(builtInRoot, "read-worklist", "SKILL.md")),
        },
        {
          name: "read-references",
          path: realpathSync(join(builtInRoot, "read-references", "SKILL.md")),
        },
        {
          name: "review-helper",
          path: realpathSync(join(userSkillsRoot, "review-helper", "SKILL.md")),
        },
      ]);
      expect(CODEX_APP_SERVER_SKILL_SELECTIONS.follow_up_run).toEqual({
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
      });
      expect(CODEX_APP_SERVER_SKILL_SELECTIONS.chat_assistant.contextApiScopes).toContain(
        "messages:read",
      );
      expect(CODEX_APP_SERVER_SKILL_SELECTIONS.chat_assistant.contextApiScopes).toContain(
        "skills:list",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves chat assistant with read-only user skill visibility", () => {
    const root = join(tmpdir(), `tutti-chat-assistant-skills-${process.pid}-${Date.now()}`);
    try {
      createSkillDirectory(root, "read-main-chat");
      createSkillDirectory(root, "read-project-docs");
      createSkillDirectory(root, "read-scratchpad");
      createSkillDirectory(root, "read-worklist");
      createSkillDirectory(root, "read-references");
      createSkillDirectory(root, "read-user-skills");

      expect(
        resolveCodexAppServerSkillInputs({
          selectionName: "chat_assistant",
          builtInSkillsRoot: root,
        }),
      ).toEqual([
        { name: "read-main-chat", path: realpathSync(join(root, "read-main-chat", "SKILL.md")) },
        {
          name: "read-project-docs",
          path: realpathSync(join(root, "read-project-docs", "SKILL.md")),
        },
        { name: "read-scratchpad", path: realpathSync(join(root, "read-scratchpad", "SKILL.md")) },
        { name: "read-worklist", path: realpathSync(join(root, "read-worklist", "SKILL.md")) },
        { name: "read-references", path: realpathSync(join(root, "read-references", "SKILL.md")) },
        {
          name: "read-user-skills",
          path: realpathSync(join(root, "read-user-skills", "SKILL.md")),
        },
      ]);
      expect(CODEX_APP_SERVER_SKILL_SELECTIONS.chat_assistant).toEqual({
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
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves task_compile with Project Docs, Worklist, and References access", () => {
    const root = join(tmpdir(), `tutti-task-compile-skills-${process.pid}-${Date.now()}`);
    try {
      createSkillDirectory(root, "read-project-docs");
      createSkillDirectory(root, "read-worklist");
      createSkillDirectory(root, "read-references");

      expect(
        resolveCodexAppServerSkillInputs({
          selectionName: "task_compile",
          builtInSkillsRoot: root,
        }),
      ).toEqual([
        {
          name: "read-project-docs",
          path: realpathSync(join(root, "read-project-docs", "SKILL.md")),
        },
        { name: "read-worklist", path: realpathSync(join(root, "read-worklist", "SKILL.md")) },
        { name: "read-references", path: realpathSync(join(root, "read-references", "SKILL.md")) },
      ]);
      expect(CODEX_APP_SERVER_SKILL_SELECTIONS.task_compile).toEqual({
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
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves context_sync with Project Docs, Worklist, and References access", () => {
    const root = join(tmpdir(), `tutti-context-sync-skills-${process.pid}-${Date.now()}`);
    try {
      createSkillDirectory(root, "read-project-docs");
      createSkillDirectory(root, "read-worklist");
      createSkillDirectory(root, "read-references");

      expect(
        resolveCodexAppServerSkillInputs({
          selectionName: "context_sync",
          builtInSkillsRoot: root,
        }),
      ).toEqual([
        {
          name: "read-project-docs",
          path: realpathSync(join(root, "read-project-docs", "SKILL.md")),
        },
        { name: "read-worklist", path: realpathSync(join(root, "read-worklist", "SKILL.md")) },
        { name: "read-references", path: realpathSync(join(root, "read-references", "SKILL.md")) },
      ]);
      expect(CODEX_APP_SERVER_SKILL_SELECTIONS.context_sync).toEqual({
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
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves reference_summary_refresh without context skills", () => {
    expect(
      resolveCodexAppServerSkillInputs({
        selectionName: "reference_summary_refresh",
        builtInSkillsRoot: join(tmpdir(), `tutti-reference-summary-skills-${process.pid}`),
      }),
    ).toEqual([]);
    expect(CODEX_APP_SERVER_SKILL_SELECTIONS.reference_summary_refresh).toEqual({
      builtInSkillNames: [],
      userSkillMode: "disabled",
      contextApiScopes: [],
    });
  });

  it("uses one read-references skill for formal files and on-demand external copies", () => {
    const selection = resolveCodexAppServerSkillInputs({ selectionName: "task_compile" });
    const referenceSkill = selection.find((skill) => skill.name === "read-references");

    expect(referenceSkill).toBeDefined();
    const body = readFileSync(referenceSkill?.path ?? "", "utf8");
    expect(body).toContain("/references/external/file?source_ref=");
    expect(body).toContain("Do not call the platform directly");
    expect(body).toContain("local content with the saved summary, not with the cloud");
    expect(body).toContain('provenance.verification = "local_only"');
    expect(body).toContain('"verification":"this_invocation"');
    expect(body).toContain("A later invocation must check again");
    expect(selection.filter((skill) => skill.name === "read-references")).toHaveLength(1);
  });

  it("fails fast when a configured built-in skill is missing", () => {
    const root = join(tmpdir(), `tutti-missing-skill-${process.pid}-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    try {
      expect(() =>
        resolveCodexAppServerSkillInputs({
          selectionName: "context_sync",
          builtInSkillsRoot: root,
        }),
      ).toThrow(CodexAppServerSkillSelectionError);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
