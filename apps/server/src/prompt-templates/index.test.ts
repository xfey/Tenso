import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CODEX_APP_SERVER_SKILL_SELECTIONS,
  type CodexAppServerSkillSelectionName,
} from "../providers/openai/app-server/skills.js";
import { PromptTemplateError, renderPromptTemplate } from "./index.js";

function withTempPrompts<T>(fn: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), "tutti-prompts-"));
  try {
    mkdirSync(join(root, "procedures"), { recursive: true });
    mkdirSync(join(root, "codex"), { recursive: true });
    mkdirSync(join(root, "runs"), { recursive: true });
    writeFileSync(
      join(root, "procedures", "task-compile.md"),
      "Bootstrap {{workflow_input_json}}\n",
      "utf8",
    );
    writeFileSync(join(root, "procedures", "context-sync.md"), "Context context_sync\n", "utf8");
    writeFileSync(
      join(root, "procedures", "project-brief-refresh.md"),
      "Project brief {{workflow_input_json}}\n",
      "utf8",
    );
    writeFileSync(
      join(root, "procedures", "scratchpad-refresh.md"),
      "<!--\ntemplate_key: procedures.scratchpad_refresh\n-->\nHello {{name}}\n{{payload_json}}\n",
      "utf8",
    );
    writeFileSync(join(root, "procedures", "task-compile.md"), "Task {{name}}\n", "utf8");
    writeFileSync(
      join(root, "procedures", "follow-up-check.md"),
      "Follow-up follow_up_check\n{{workflow_input_json}}\n",
      "utf8",
    );
    writeFileSync(join(root, "chat-assistant.md"), "Chat {{assistant_context_json}}\n", "utf8");
    writeFileSync(join(root, "codex", "no-write-smoke.md"), "Smoke", "utf8");
    writeFileSync(
      join(root, "runs", "task-execute.md"),
      "Execute {{execution_input_json}}\n",
      "utf8",
    );
    writeFileSync(join(root, "runs", "task-finalize.md"), "Finalize {{result_contract}}\n", "utf8");
    writeFileSync(
      join(root, "runs", "task-recovery.md"),
      "Recovery {{recovery_input_json}}\n{{result_contract}}\n",
      "utf8",
    );
    writeFileSync(join(root, "runs", "task-result-contract.md"), "Result contract\n", "utf8");

    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("prompt template renderer", () => {
  it("renders registered templates with explicit variables", () => {
    withTempPrompts((root) => {
      const rendered = renderPromptTemplate({
        promptsRoot: root,
        templateKey: "procedures.scratchpad_refresh",
        variables: {
          name: "Ada",
          payload_json: { ok: true },
        },
      });
      expect(rendered).toContain('"ok": true');
      expect(rendered).not.toContain("template_key");
    });
  });

  it("renders Phase 6 read-only Procedure templates", () => {
    withTempPrompts((root) => {
      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.task_compile",
          variables: {
            name: "Fixture",
          },
        }),
      ).toContain("Task Fixture");

      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.context_sync",
        }),
      ).toContain("context_sync");

      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.project_brief_refresh",
          variables: {
            workflow_input_json: { docs: [] },
          },
        }),
      ).toContain("Project brief");
    });
  });

  it("renders the follow-up check Procedure template", () => {
    withTempPrompts((root) => {
      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.follow_up_check",
          variables: {
            workflow_input_json: { title: "Task prompt test" },
          },
        }),
      ).toContain("follow_up_check");
    });
  });

  it("renders the staged task Run templates", () => {
    withTempPrompts((root) => {
      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "runs.task_execute",
          variables: { execution_input_json: { goal: "Implement the task" } },
        }),
      ).toContain("Implement the task");
      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "runs.task_finalize",
          variables: { result_contract: "Result contract" },
        }),
      ).toContain("Result contract");
      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "runs.task_recovery",
          variables: {
            recovery_input_json: { provider_output_failure: "malformed_json" },
            result_contract: "Result contract",
          },
        }),
      ).toContain("malformed_json");
    });
  });

  it("renders the read-only chat assistant template", () => {
    withTempPrompts((root) => {
      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "chat.assistant",
          variables: {
            assistant_context_json: {
              project: { display_name: "Example" },
              trigger: { author_display_name: "Ada", text: "@tenso 这个项目入口在哪里？" },
              recent_messages: [{ author_display_name: "Ada", text: "最近在讨论入口。" }],
            },
          },
        }),
      ).toContain("@tenso 这个项目入口在哪里？");
    });
  });

  it("keeps active task Run templates explicit about artifact declarations", () => {
    const taskRun = renderPromptTemplate({
      templateKey: "runs.task_execute",
      variables: {
        execution_input_json: {
          title: "Build a preview page",
          goal: "Create a user-viewable page.",
          scope: ["web"],
        },
      },
    });

    for (const rendered of [taskRun]) {
      expect(rendered).toContain("tutti.artifact.json");
      expect(rendered).toContain('"kind": "static"');
      expect(rendered).toContain('"root": "dist"');
      expect(rendered).toContain('"kind": "server"');
      expect(rendered).toContain('"cwd": "."');
      expect(rendered).toContain('"entry": "/"');
      expect(rendered).toContain('"network": false');
      expect(rendered).toContain("artifact:preview");
      expect(rendered).toContain("HOST");
      expect(rendered).toContain("PORT");
      expect(rendered).toContain("Never add `script`, `ready_path`, `port`");
      expect(rendered).toContain("Do not modify it for unrelated tasks");
    }
  });

  it("keeps active task Run templates explicit about repository-owned ignore policy", () => {
    const renderedTemplates = [
      renderPromptTemplate({
        templateKey: "runs.task_execute",
        variables: { execution_input_json: {} },
      }),
    ];

    for (const rendered of renderedTemplates) {
      expect(rendered).toContain("inspect Git status");
      expect(rendered).toContain("repository's own `.gitignore`");
      expect(rendered).toContain("project conventions");
      expect(rendered).toContain("Keep intentional source Git-visible");
      expect(rendered).toContain("Read a relevant source file before relying on it");
    }
  });

  it("keeps downloadable outputs Git-visible and separate from shared reference uploads", () => {
    const taskRun = renderPromptTemplate({
      templateKey: "runs.task_execute",
      variables: { execution_input_json: {} },
    });
    const taskCompile = renderPromptTemplate({
      templateKey: "procedures.task_compile",
      variables: { workflow_input_json: {} },
    });

    for (const rendered of [taskRun, taskCompile]) {
      expect(rendered.toLowerCase()).toContain("shar");
      expect(rendered).toContain("docs/reference/");
      expect(rendered).not.toContain("docs/reference/tutti");
    }
    expect(taskRun).toContain("`outputs/`");
    expect(taskRun).toContain("Git-visible");
    expect(taskCompile).toContain("Git-visible `outputs/**`");
    expect(taskRun).toContain("docs/reference/README.md` is Host-owned");
    expect(taskRun).toContain("docs/reference/files/");
    expect(taskRun).toContain("docs/reference/images/");
  });

  it("keeps taskization and Run clarification on the shared human-decision boundary", () => {
    const taskCompile = renderPromptTemplate({
      templateKey: "procedures.task_compile",
      variables: { workflow_input_json: {} },
    });
    const taskRun = renderPromptTemplate({
      templateKey: "runs.task_execute",
      variables: { execution_input_json: {} },
    });
    const continuation = renderPromptTemplate({
      templateKey: "runs.task_execute",
      variables: { execution_input_json: { continuation: {} } },
    });
    const retry = renderPromptTemplate({
      templateKey: "runs.task_recovery",
      variables: { recovery_input_json: {}, result_contract: "Result contract" },
    });
    const resultContract = renderPromptTemplate({ templateKey: "runs.task_result_contract" });
    const followUp = renderPromptTemplate({
      templateKey: "procedures.follow_up_check",
      variables: { workflow_input_json: {} },
    });

    expect(taskCompile).toContain(
      "When proposed work materially depends on a recent reference, read the relevant source before freezing the task contract; do not rely on its summary alone.",
    );
    expect(taskCompile).toContain("one coherent formal task contract");
    expect(taskCompile).toContain("unresolved material ambiguity or conflict");
    expect(taskCompile).toContain("choosing the users' intent");
    expect(taskRun).toContain("Use implementation judgment for choices already bounded");
    expect(taskRun).toContain("choosing between incompatible requirements or source facts");
    expect(taskRun).toContain("Handle implementation difficulty, tooling failures");
    expect(continuation).toContain("do not repeat a resolved question");
    expect(retry).toContain("Continue the same task from the current project state");
    expect(resultContract).toContain("requires a human to interpret intent");
    expect(followUp).toContain("resolve that decision within the same frozen task contract");
    expect(followUp).toContain("honoring the answers would change the task's goal or scope");
    expect(followUp).toContain("implementation choices that remain the Run's responsibility");

    for (const rendered of [taskCompile, taskRun, continuation, retry, resultContract, followUp]) {
      expect(rendered).not.toMatch(/speaker|accessibility|venue capacity/iu);
    }
  });

  it("keeps Artifact applicability transient, explicit, and positively biased", () => {
    const rendered = renderPromptTemplate({
      templateKey: "artifacts.applicability",
      variables: {
        applicability_input_json: {
          task: {
            title: "Update project entry",
            goal: "Update the project entry.",
            scope: ["Keep behavior stable."],
          },
          candidate: {
            changed_paths: ["src/index.ts"],
            diff_facts: "M src/index.ts",
            repo_evidence: ["root package.json exists"],
          },
        },
      },
    });
    expect(rendered).toContain('"artifact_required"');
    expect(rendered).toContain('"not_applicable"');
    expect(rendered).toContain("Ambiguity must resolve to `artifact_required`");
    expect(rendered).toContain('"reason"');
    expect(rendered).not.toContain("task_id");
    expect(rendered).not.toContain("activity_ref");
  });

  it("renders the real Codex no-write smoke template with the sentinel", () => {
    const rendered = renderPromptTemplate({
      templateKey: "codex.no_write_smoke",
      variables: {
        smoke_sentinel: "TUTTI_SMOKE_SENTINEL_TEST",
      },
    });

    expect(rendered).toContain("TUTTI_SMOKE_SENTINEL_TEST");
    expect(rendered).toContain('"sentinel"');
    expect(rendered).toContain("README.md");
  });

  it("allows explicit documentation deliverables without requiring baseline initialization", () => {
    const scratchpadRefresh = renderPromptTemplate({
      templateKey: "procedures.scratchpad_refresh",
      variables: {
        workflow_input_json: { worklist: { modules: [] }, messages: [] },
      },
    });
    const taskCompile = renderPromptTemplate({
      templateKey: "procedures.task_compile",
      variables: {
        workflow_input_json: {
          scratchpad: {
            topic: "",
            background_summary: "",
            current_consensus: [],
            open_questions: [],
            task_changes: [],
          },
          worklist: { modules: [] },
        },
      },
    });

    expect(scratchpadRefresh).toContain("Project docs are optional references");
    expect(scratchpadRefresh).toContain("author_display_name");
    expect(scratchpadRefresh).toContain("`assistant` for ordinary Tenso discussion");
    expect(scratchpadRefresh).toContain("call the assistant Tenso");
    expect(scratchpadRefresh).toContain("Preserve exact quotations, user/project names");
    expect(scratchpadRefresh).toContain("active_task_compile");
    expect(scratchpadRefresh).toContain("Only `messages` can express new intent");
    expect(scratchpadRefresh).toContain("project_brief");
    expect(scratchpadRefresh).toContain("lightweight observer");
    expect(scratchpadRefresh).toContain("business object has exactly one key: `result`");
    expect(scratchpadRefresh).toContain("place this entire object under `output`");
    expect(scratchpadRefresh).toContain("preserve that request in `task_changes`");
    expect(taskCompile).toContain("internal procedure");
    expect(taskCompile).toContain("Missing, incomplete, stale, or unreadable project docs");
    expect(taskCompile).toContain("Never create tasks for Tenso internal procedures");
    expect(taskCompile).toContain("read-project-docs");
    expect(taskCompile).toContain('"module_ref"');
    expect(taskCompile).toContain("worklist.modules[].id");
    expect(taskCompile).toContain("source_messages");
    expect(taskCompile).toContain("clarification_rounds");
    expect(taskCompile).toContain("immutable five-field summary");
    expect(taskCompile).toContain("frozen discussion submitted for this workflow");
    expect(taskCompile).toContain("clearly withdraw or end the pinned submission");
    expect(taskCompile).toContain(
      "When proposed work materially depends on a recent reference, read the relevant source before freezing the task contract; do not rely on its summary alone.",
    );
    expect(taskCompile).not.toContain("context_entry_json");
  });

  it("keeps discussion compaction prompts from dropping task-critical user details", () => {
    const scratchpadRefresh = renderPromptTemplate({
      templateKey: "procedures.scratchpad_refresh",
      variables: {
        workflow_input_json: { worklist: { modules: [] }, messages: [] },
      },
    });
    const taskCompile = renderPromptTemplate({
      templateKey: "procedures.task_compile",
      variables: {
        workflow_input_json: {
          scratchpad: {
            topic: "",
            background_summary: "",
            current_consensus: [],
            open_questions: [],
            task_changes: [],
          },
          worklist: { modules: [] },
        },
      },
    });

    expect(scratchpadRefresh).toContain("preserve user-provided non-secret details");
    expect(taskCompile).toContain("Preserve user-provided non-secret details");
    expect(taskCompile).toContain(
      "When execution depends on exact supplied material, describe how it should be used without copying the full material into the task.",
    );
    expect(scratchpadRefresh).not.toContain("local absolute paths");
    expect(taskCompile).not.toContain("local absolute paths");
  });

  it("keeps model-facing source boundaries positive and aligned with selected skills", () => {
    const taskCompile = renderPromptTemplate({
      templateKey: "procedures.task_compile",
      variables: { workflow_input_json: {} },
    });
    const taskRun = renderPromptTemplate({
      templateKey: "runs.task_execute",
      variables: { execution_input_json: {} },
    });
    const continuation = renderPromptTemplate({
      templateKey: "runs.task_execute",
      variables: { execution_input_json: { continuation: {} } },
    });
    const retry = renderPromptTemplate({
      templateKey: "runs.task_recovery",
      variables: { recovery_input_json: {}, result_contract: "Result contract" },
    });
    const followUp = renderPromptTemplate({
      templateKey: "procedures.follow_up_check",
      variables: { workflow_input_json: {} },
    });
    const artifact = renderPromptTemplate({
      templateKey: "artifacts.applicability",
      variables: { applicability_input_json: {} },
    });
    const referenceSummary = renderPromptTemplate({
      templateKey: "procedures.reference_file_summary",
    });

    expect(taskCompile).toContain("Use source messages and clarification answers");
    for (const rendered of [taskRun, continuation]) {
      expect(rendered).toContain(
        "supply exact source material without creating additional objectives",
      );
      expect(rendered).not.toContain("Do not use main chat or Scratchpad as hidden scope");
    }
    expect(followUp).toContain("complete context for this decision");
    expect(artifact).toContain("only on the supplied task, diff, and repository evidence");
    expect(referenceSummary).toContain("copied file is the only evidence");

    const retiredPhrases = [
      "Concurrent main-chat discussion",
      "never use skills to find concurrent chat",
      "do not inspect files, repository state, Worklist, Scratchpad",
      "No project repository context, chat history, Worklist state",
      "Do not infer hidden requirements from chat",
    ];
    for (const rendered of [
      taskCompile,
      taskRun,
      continuation,
      retry,
      followUp,
      artifact,
      referenceSummary,
    ]) {
      for (const phrase of retiredPhrases) {
        expect(rendered).not.toContain(phrase);
      }
    }

    const appServerPrompts: Array<{
      selection: CodexAppServerSkillSelectionName;
      rendered: string;
    }> = [
      {
        selection: "task_compile",
        rendered: taskCompile,
      },
      {
        selection: "context_sync",
        rendered: renderPromptTemplate({ templateKey: "procedures.context_sync" }),
      },
      {
        selection: "reference_summary_refresh",
        rendered: referenceSummary,
      },
      {
        selection: "workspace_write_run",
        rendered: taskRun,
      },
      {
        selection: "workspace_write_run",
        rendered: retry,
      },
      {
        selection: "follow_up_run",
        rendered: continuation,
      },
      {
        selection: "chat_assistant",
        rendered: renderPromptTemplate({
          templateKey: "chat.assistant",
          variables: { assistant_context_json: {} },
        }),
      },
    ];

    for (const { selection, rendered } of appServerPrompts) {
      const selected = new Set(CODEX_APP_SERVER_SKILL_SELECTIONS[selection].builtInSkillNames);
      const mentioned = new Set(
        [...rendered.matchAll(/`(read-[a-z-]+)`/gu)].map((match) => match[1]),
      );
      for (const skillName of mentioned) {
        expect([...selected]).toContain(skillName);
      }
    }

    for (const rendered of [taskCompile, taskRun, continuation, retry]) {
      expect(rendered).not.toContain("`read-main-chat`");
      expect(rendered).not.toContain("`read-scratchpad`");
    }
  });

  it("keeps proactive Scratchpad intervention narrow but useful", () => {
    const scratchpadRefresh = renderPromptTemplate({
      templateKey: "procedures.scratchpad_refresh",
      variables: {
        workflow_input_json: { worklist: { modules: [] }, messages: [] },
      },
    });

    expect(scratchpadRefresh).toContain("materially conflicting decisions or assumptions");
    expect(scratchpadRefresh).toContain("explicitly stuck on a high-impact choice");
    expect(scratchpadRefresh).toContain("high-impact decision is being treated as settled");
    expect(scratchpadRefresh).toContain("grounded in current-cycle human `messages`");
    expect(scratchpadRefresh).toContain("cost of staying silent");
    expect(scratchpadRefresh).toContain("optional improvement");
    expect(scratchpadRefresh).toContain("low-impact reversible detail");
    expect(scratchpadRefresh).toContain("explicitly addresses `@tenso`");
    expect(scratchpadRefresh).toContain("not present Tenso's view as team consensus");
  });

  it("keeps explicit document maintenance optional and grounded in repository facts", () => {
    const contextSync = renderPromptTemplate({
      templateKey: "procedures.context_sync",
    });

    expect(contextSync).not.toContain("repo_context");
    expect(contextSync).toContain("read-project-docs");
    expect(contextSync).toContain("read-references");
    expect(contextSync).toContain("no required headings");
    expect(contextSync).toContain("current repository implementation");
    expect(contextSync).toContain("updates");
    expect(contextSync).not.toContain("workflow_input_json");
    expect(contextSync).not.toContain("trigger");
    expect(contextSync).not.toContain("context_entry_json");
  });

  it("keeps the Project Brief refresh prompt compact and derived from Project Docs", () => {
    const rendered = renderPromptTemplate({
      templateKey: "procedures.project_brief_refresh",
      variables: {
        workflow_input_json: {
          docs: [
            {
              doc_key: "product",
              path: "product.md",
              status: "available",
              content: "# Product\n\n## Purpose\nA small app.",
            },
          ],
        },
      },
    });

    expect(rendered).toContain("Project Brief");
    expect(rendered).toContain("optional Project Docs");
    expect(rendered).toContain("not an additional project document");
    expect(rendered).not.toContain("repo_context");
    expect(rendered).not.toContain("template_key");
  });

  it("keeps the reference summary prompt isolated from workflow input variables", () => {
    const rendered = renderPromptTemplate({
      templateKey: "procedures.reference_file_summary",
    });

    expect(rendered).toContain("isolated temporary directory");
    expect(rendered).toContain("exactly one copied target reference file");
    expect(rendered).toContain('"summarized"');
    expect(rendered).toContain('"unavailable"');
    expect(rendered).toContain("without reproducing source sentences, rows");
    expect(rendered).toContain("Content sensitivity alone does not make a summary unavailable");
    expect(rendered).toContain("only if the file cannot be accessed, decoded, or understood");
    expect(rendered).not.toContain("appears to contain credentials");
    expect(rendered).not.toContain("workflow_input_json");
    expect(rendered).not.toContain("context_entry_json");
    expect(rendered).not.toContain("workflow_ref");
    expect(rendered).not.toContain("activity_ref");
    expect(rendered).not.toContain("template_key");
  });

  it("fails fast for missing variables and missing templates", () => {
    withTempPrompts((root) => {
      expect(() =>
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.scratchpad_refresh",
          variables: { name: "Ada" },
        }),
      ).toThrow(PromptTemplateError);

      rmSync(join(root, "procedures", "task-compile.md"));
      expect(() =>
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.task_compile",
          variables: { name: "Ada" },
        }),
      ).toThrow(PromptTemplateError);
    });
  });

  it("redacts rendered variable content before secret checks", () => {
    withTempPrompts((root) => {
      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.scratchpad_refresh",
          variables: {
            name: "Ada",
            payload_json: "sk-proj-example-secret",
          },
        }),
      ).toContain("[REDACTED:provider_api_key]");
    });
  });

  it("redacts secret-like values inside task source messages", () => {
    const rendered = renderPromptTemplate({
      templateKey: "runs.task_execute",
      variables: {
        execution_input_json: {
          title: "Use submitted configuration",
          goal: "Apply the submitted non-secret settings.",
          scope: ["Keep credentials out of source"],
          source_messages: [
            {
              role: "human",
              author_display_name: "Ada",
              text: "Accidentally pasted sk-proj-example-secret here.",
            },
          ],
        },
      },
    });

    expect(rendered).toContain("[REDACTED:provider_api_key]");
    expect(rendered).not.toContain("sk-proj-example-secret");
  });

  it("rejects secret-like template file content", () => {
    withTempPrompts((root) => {
      writeFileSync(
        join(root, "procedures", "scratchpad-refresh.md"),
        "Hello {{name}}\nsk-proj-example-secret\n",
        "utf8",
      );

      expect(() =>
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.scratchpad_refresh",
          variables: {
            name: "Ada",
          },
        }),
      ).toThrow(PromptTemplateError);
    });
  });

  it("allows repository text that contains non-Tenso template syntax", () => {
    withTempPrompts((root) => {
      expect(
        renderPromptTemplate({
          promptsRoot: root,
          templateKey: "procedures.scratchpad_refresh",
          variables: {
            name: "Ada",
            payload_json: {
              path: "_layouts/default.html",
              text: "{{ site.title }}",
            },
          },
        }),
      ).toContain("{{ site.title }}");
    });
  });
});
