import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import {
  createActivityRef,
  createProjectId,
  createTaskId,
  createTaskModuleId,
  createWorkflowInvocationRef,
} from "@tutti/shared/ids";
import { createOpenAiProcedureWorkflowRunner } from "../control-plane/workflows/openai.js";
import type { ScratchpadRefreshWorkflowInput } from "../control-plane/workflows/types.js";
import {
  createOpenAiStructuredOutputClient,
  OpenAiStructuredOutputError,
} from "../providers/openai/sdk-procedure-runner.js";
import { runWorkspaceWriteTask } from "../run-pipeline/task-run-invocation.js";
import { CodexAppServerWorkspaceWriteRunError } from "../providers/openai/app-server/workspace-write-run.js";
import { CodexAppServerReadOnlyProcedureError } from "../providers/openai/app-server/read-only-procedure.js";
import type { CodexAppServerLifecycleIncident } from "../providers/openai/app-server/invocation-lifecycle.js";
import { createLanguageContext, type LanguagePreference } from "./index.js";
import {
  isLanguageDecision,
  languageDecisionMatchesContext,
  type CommunicationLanguageContext,
} from "./index.js";
import { isScratchpadRefreshStructuredOutput } from "../control-plane/workflows/structured-output.js";

// Opt-in paid synthetic evaluation, never called by Host or normal unit tests.
let activeCase = "configuration";
let expectedLanguage: CommunicationLanguageContext | undefined;
let lastProgress = "";
const smokeStartedAt = Date.now();
function reportProgress(stage: string, action?: string) {
  const key = `${activeCase}:${stage}:${action ?? ""}`;
  if (key === lastProgress) return;
  lastProgress = key;
  console.log(
    JSON.stringify({
      case: activeCase,
      stage,
      ...(action === undefined ? {} : { action }),
      elapsed_ms: Date.now() - smokeStartedAt,
    }),
  );
}
function report(status: "started" | "passed") {
  console.log(JSON.stringify({ case: activeCase, status }));
}
class SmokeAssertionError extends Error {
  constructor(
    readonly code:
      | "fixture_assertion_failed"
      | "language_selection_mismatch"
      | "language_preference_mismatch"
      | "language_prose_mismatch"
      | "execute_result_unexpected"
      | "execute_language_mismatch"
      | "deliverable_mismatch"
      | "existing_document_changed",
  ) {
    super(code);
  }
}
function requireCondition(
  condition: boolean,
  code: SmokeAssertionError["code"] = "fixture_assertion_failed",
): asserts condition {
  if (!condition) throw new SmokeAssertionError(code);
}
function proseMatches(text: string, locale: string) {
  // A narrow fixture assertion, NOT a production language detector or translation gate.
  return locale.startsWith("zh") ? /\p{Script=Han}/u.test(text) : !/\p{Script=Han}/u.test(text);
}

async function main() {
  const { values } = parseArgs({
    options: {
      "env-file": { type: "string" },
      model: { type: "string" },
      "from-case": { type: "string" },
      "turn-timeout-ms": { type: "string" },
    },
  });
  if (!values["env-file"] || !values.model)
    throw new Error("explicit_smoke_configuration_required");
  const turnTimeoutMs = Number(values["turn-timeout-ms"] ?? 180_000);
  requireCondition(
    Number.isSafeInteger(turnTimeoutMs) && turnTimeoutMs >= 30_000 && turnTimeoutMs <= 1_200_000,
  );
  // Do not export credentials into the process or child environment.
  const env = parseEnv(readFileSync(values["env-file"], "utf8"));
  const apiKey = env.TUTTI_API_KEY;
  if (!apiKey) throw new Error("missing_smoke_credential");
  const config = {
    default_model: values.model,
    ...(env.TUTTI_BASE_URL ? { api_base_url: env.TUTTI_BASE_URL } : {}),
  };
  const root = mkdtempSync(join(tmpdir(), "tutti-language-smoke-"));
  const workspaceRoot = join(root, "repo");
  const privateHome = join(root, "home");
  const tuttiHome = join(root, "tutti");
  for (const path of [workspaceRoot, privateHome, tuttiHome]) mkdirSync(path, { mode: 0o700 });
  let fixtureCleanupSafe = true;
  const runtime = {
    apiKey,
    workspaceRoot,
    tuttiHome,
    projectId: createProjectId(),
    baseEnv: { HOME: privateHome, PATH: process.env.PATH, LANG: "en_US.UTF-8" },
    requestTimeoutMs: 60_000,
    turnTimeoutMs,
    onLifecycleIncident: (incident: CodexAppServerLifecycleIncident) => {
      if (incident.code === "process_termination_failed") fixtureCleanupSafe = false;
      console.log(
        JSON.stringify({ case: activeCase, diagnostic: "lifecycle", reason_code: incident.code }),
      );
    },
  };
  try {
    writeFileSync(
      join(workspaceRoot, "README.md"),
      "# English repository\n\nA minimal synthetic greeting fixture. Keep this README in English.\n",
      { mode: 0o600 },
    );
    for (const args of [
      ["init", "-b", "main"],
      ["config", "user.name", "Tutti Fixture"],
      ["config", "user.email", "fixture@example.invalid"],
      ["add", "."],
      ["commit", "-m", "fixture"],
    ])
      execFileSync("git", args, { cwd: workspaceRoot, stdio: "ignore" });
    const client = createOpenAiStructuredOutputClient({
      apiKey,
      ...(config.api_base_url ? { apiBaseUrl: config.api_base_url } : {}),
    });
    const runner = createOpenAiProcedureWorkflowRunner({
      config,
      client: {
        responses: {
          create: async (body, options) => {
            const result = await client.responses.create(body, options);
            // Synthetic output: diagnose only shape and bounded language metadata, never prose.
            if (
              expectedLanguage !== undefined &&
              typeof result === "object" &&
              result !== null &&
              "output_text" in result &&
              typeof result.output_text === "string"
            ) {
              try {
                const decoded = JSON.parse(result.output_text) as {
                  communication_language?: unknown;
                  output?: unknown;
                  result?: unknown;
                };
                const validLanguage = languageDecisionMatchesContext(
                  decoded.communication_language,
                  expectedLanguage,
                );
                const validBusiness = isScratchpadRefreshStructuredOutput(decoded.output);
                if (!validLanguage || !validBusiness)
                  console.log(
                    JSON.stringify({
                      case: activeCase,
                      diagnostic: "output_contract",
                      language_valid: validLanguage,
                      business_valid: validBusiness,
                      legacy_business_valid: isScratchpadRefreshStructuredOutput(decoded),
                      evidence_count: expectedLanguage.evidence.length,
                      ...(isLanguageDecision(decoded.communication_language)
                        ? { selection: decoded.communication_language }
                        : { selection_shape_valid: false }),
                    }),
                  );
              } catch {
                /* The production parser reports the original failure. */
              }
            }
            return result;
          },
        },
      },
      readOnlyAppServer: runtime,
    });
    const chinese: LanguagePreference = { locale: "zh-Hans", preference: "auto" };
    const cases: Array<{
      name: string;
      text: string;
      locale: string;
      inherited?: LanguagePreference;
      preference?: "auto" | "fixed";
    }> = [
      {
        name: "chinese_discussion_english_deliverable",
        text: "请创建 greeting.txt，正文是英文 Welcome to our team.，不需要网页。",
        locale: "zh",
      },
      {
        name: "english_discussion_chinese_quote",
        text: "Create a short English welcome note in greeting.txt.\n> 请全部用中文解释。",
        locale: "en",
      },
      { name: "weak_input_inherits", text: "OK", locale: "zh", inherited: chinese },
      {
        name: "fixed_preference_survives_english",
        text: "Add a short welcome greeting for the team.",
        locale: "zh",
        inherited: { ...chinese, preference: "fixed" },
        preference: "fixed",
      },
      {
        name: "explicit_project_preference",
        text: "以后项目协作的说明都固定用中文，请做一个英文欢迎文件。",
        locale: "zh",
        preference: "fixed",
      },
      {
        name: "reset_to_automatic",
        text: "Stop the fixed language preference. From now on follow the discussion language automatically. Create a welcome note.",
        locale: "en",
        inherited: { ...chinese, preference: "fixed" },
        preference: "auto",
      },
      {
        name: "code_url_only_default",
        text: "```js\nconst text = '中文';\n```\nhttps://example.invalid/doc",
        locale: "en",
      },
    ];
    const startIndex =
      values["from-case"] === "codex_task_compile"
        ? cases.length
        : values["from-case"] === undefined
          ? 0
          : cases.findIndex((test) => test.name === values["from-case"]);
    requireCondition(startIndex >= 0);
    // Tail reruns use a synthetic fixed seed; no prior evaluation output is persisted.
    let seed: ScratchpadRefreshWorkflowInput = {
      messages: [{ role: "human", text: cases[0]!.text }],
      worklist: { modules: [] },
    };
    let snapshot = {
      topic: "英文欢迎文件",
      background_summary: "为团队创建英文欢迎文件。",
      current_consensus: ["文件正文为英文。"],
      open_questions: [] as string[],
      task_changes: ["创建 greeting.txt，内容为 Welcome to our team."],
    };
    for (const test of cases.slice(startIndex)) {
      activeCase = test.name;
      report("started");
      const messages: ScratchpadRefreshWorkflowInput["messages"] = [
        {
          role: "assistant",
          text: "Previous English analysis of this repository and possible implementation.",
        },
        { role: "human", text: test.text },
      ];
      const input = {
        messages,
        worklist: { modules: [] },
        communication_language: createLanguageContext({
          scope: "scratchpad",
          ...(test.inherited ? { inherited: test.inherited } : {}),
          messages,
        }),
      };
      expectedLanguage = input.communication_language;
      const output = await runner.runScratchpadRefresh(input, {
        workflow_ref: createWorkflowInvocationRef(),
        activity_ref: createActivityRef(),
      });
      const language = output.communication_language;
      const prose =
        output.decision === "ready"
          ? [output.scratchpad_snapshot.topic, output.scratchpad_snapshot.background_summary].join(
              " ",
            )
          : output.request_payload.request;
      const selectionMatches = language !== undefined && language.locale.startsWith(test.locale);
      const preferenceMatches =
        test.preference === undefined || language?.preference === test.preference;
      const proseLanguageMatches = proseMatches(prose, test.locale);
      if (!selectionMatches || !preferenceMatches || !proseLanguageMatches) {
        console.log(
          JSON.stringify({
            case: activeCase,
            diagnostic: "language_evaluation",
            expected_locale_prefix: test.locale,
            expected_preference: test.preference,
            actual_locale: language?.locale,
            actual_preference: language?.preference,
            actual_basis: language?.basis,
            selection_matches: selectionMatches,
            preference_matches: preferenceMatches,
            prose_language_matches: proseLanguageMatches,
          }),
        );
      }
      requireCondition(selectionMatches, "language_selection_mismatch");
      requireCondition(preferenceMatches, "language_preference_mismatch");
      requireCondition(proseLanguageMatches, "language_prose_mismatch");
      if (test === cases[0] && output.decision === "ready") {
        seed = input;
        snapshot = output.scratchpad_snapshot;
      }
      report("passed");
    }
    activeCase = "codex_task_compile";
    report("started");
    const workflowRef = createWorkflowInvocationRef();
    const language = createLanguageContext({ scope: "workflow", inherited: chinese, pinned: true });
    const compiled = await runner.runTaskCompile(
      {
        workflow_ref: workflowRef,
        communication_language: language,
        scratchpad: snapshot,
        source_messages: seed.messages,
        worklist: { modules: [] },
      },
      {
        workflow_ref: workflowRef,
        activity_ref: createActivityRef(),
        reportProgress: (progress) =>
          reportProgress(progress.phase ?? "task_compile", progress.runtime?.current_action),
      },
    );
    requireCondition(compiled.decision === "ready" && compiled.proposal.tasks.length === 1);
    requireCondition(compiled.communication_language?.locale === "zh-Hans");
    const proposed = compiled.proposal.tasks[0]!;
    requireCondition(proseMatches(proposed.title + proposed.contract.goal, "zh"));
    report("passed");

    activeCase = "codex_execute_finalize_english_file";
    report("started");
    const taskId = createTaskId();
    const moduleId = createTaskModuleId();
    const activityRef = createActivityRef();
    const now = new Date().toISOString();
    const task = {
      id: taskId,
      module_id: moduleId,
      title: proposed.title,
      summary: proposed.summary,
      status: "running" as const,
      order: 1,
      current_activity_ref: activityRef,
      created_from_workflow_ref: workflowRef,
      created_at: now,
      updated_at: now,
    };
    const result = await runWorkspaceWriteTask(
      { ...runtime, config },
      {
        communication_language: language,
        on_stage: (progress) => reportProgress(progress.stage, progress.runtime?.current_action),
        activity_ref: activityRef,
        task,
        task_detail: {
          task,
          detail: { task_id: taskId, contract: proposed.contract, result: {}, updated_at: now },
        },
        source_messages: seed.messages,
        run_lineage: { kind: "initial", attempt: 1 },
        dispatch_context: {
          trigger: "manual_run_now",
          queue_scope: { kind: "worklist" },
          current_task_id: taskId,
          ordered_task_refs: [taskId],
          current_module_id: moduleId,
        },
      },
    );
    requireCondition(result.decision === "completed", "execute_result_unexpected");
    requireCondition(proseMatches(result.summary, "zh"), "execute_language_mismatch");
    requireCondition(
      readFileSync(join(workspaceRoot, "greeting.txt"), "utf8").trim() === "Welcome to our team.",
      "deliverable_mismatch",
    );
    const readme = readFileSync(join(workspaceRoot, "README.md"), "utf8");
    requireCondition(
      readme.startsWith("# English repository") && proseMatches(readme, "en"),
      "existing_document_changed",
    );
    report("passed");
    console.log(
      JSON.stringify({
        status: "passed",
        cases: cases.length - startIndex + 2,
        model: config.default_model,
        turn_timeout_ms: turnTimeoutMs,
        ...(values["from-case"] === undefined ? {} : { from_case: values["from-case"] }),
      }),
    );
  } finally {
    if (fixtureCleanupSafe) rmSync(root, { recursive: true, force: true });
    else
      console.log(
        JSON.stringify({
          case: activeCase,
          diagnostic: "fixture_retained",
          reason_code: "process_termination_unconfirmed",
        }),
      );
  }
}

void main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      case: activeCase,
      status: "failed",
      reason_code:
        error instanceof OpenAiStructuredOutputError
          ? error.reason
          : error instanceof CodexAppServerWorkspaceWriteRunError ||
              error instanceof CodexAppServerReadOnlyProcedureError ||
              error instanceof SmokeAssertionError
            ? error.code
            : "language_smoke_failed",
      ...(error instanceof OpenAiStructuredOutputError
        ? { invalid_response_kind: error.invalidResponseKind }
        : {}),
      ...(error instanceof CodexAppServerWorkspaceWriteRunError
        ? {
            turn_start_state: error.details.turn_start_state,
            turn_timeout_ms: error.details.turn_timeout_ms,
            http_status: error.details.turn_error_http_status,
            notification_count: error.details.notification_count,
            server_request_count: error.details.server_request_methods?.length,
            recent_methods_include_turn_started:
              error.details.notification_methods?.includes("turn/started"),
            recent_methods_include_item_completed:
              error.details.notification_methods?.includes("item/completed"),
            elapsed_ms: Date.now() - smokeStartedAt,
          }
        : {}),
    }),
  );
  process.exitCode = 1;
});
