import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { REDACTION_FIXTURES, redactText, redactValue } from "@tutti/shared/utils/redaction";

export type PromptTemplateKey =
  | "provider.structured_output_retry"
  | "communication_language"
  | "communication_language_result"
  | "procedures.context_sync"
  | "procedures.project_brief_refresh"
  | "procedures.scratchpad_refresh"
  | "procedures.task_compile"
  | "procedures.reference_file_summary"
  | "procedures.follow_up_check"
  | "runs.task_execute"
  | "runs.task_finalize"
  | "runs.task_recovery"
  | "runs.task_result_contract"
  | "artifacts.applicability"
  | "chat.assistant"
  | "codex.no_write_smoke"
  | "codex.structured_output_repair"
  | "codex.source_input";

export type RenderPromptTemplateOptions = {
  templateKey: PromptTemplateKey;
  variables?: Record<string, unknown>;
  promptsRoot?: string;
};

export class PromptTemplateError extends Error {
  constructor(
    public readonly code:
      | "template_not_found"
      | "template_path_invalid"
      | "missing_variable"
      | "unfilled_placeholder"
      | "secret_like_content",
    message: string,
  ) {
    super(message);
    this.name = "PromptTemplateError";
  }
}

const defaultPromptsRoot = fileURLToPath(new URL("../../prompts", import.meta.url));

const TEMPLATE_REGISTRY: Record<PromptTemplateKey, string> = {
  "provider.structured_output_retry": "structured-output-retry.md",
  communication_language: "communication-language.md",
  communication_language_result: "communication-language-result.md",
  "procedures.context_sync": "procedures/context-sync.md",
  "procedures.project_brief_refresh": "procedures/project-brief-refresh.md",
  "procedures.scratchpad_refresh": "procedures/scratchpad-refresh.md",
  "procedures.task_compile": "procedures/task-compile.md",
  "procedures.reference_file_summary": "procedures/reference-file-summary.md",
  "procedures.follow_up_check": "procedures/follow-up-check.md",
  "runs.task_execute": "runs/task-execute.md",
  "runs.task_finalize": "runs/task-finalize.md",
  "runs.task_recovery": "runs/task-recovery.md",
  "runs.task_result_contract": "runs/task-result-contract.md",
  "artifacts.applicability": "artifacts/applicability.md",
  "chat.assistant": "chat-assistant.md",
  "codex.no_write_smoke": "codex/no-write-smoke.md",
  "codex.source_input": "codex/source-input.md",
  "codex.structured_output_repair": "codex/structured-output-repair.md",
};

const PLACEHOLDER_PATTERN = /\{\{([a-zA-Z0-9_]+)\}\}/gu;
const LEADING_HTML_COMMENT_PATTERN = /^\s*(<!--[\s\S]*?-->)\s*/u;

function templatePath(promptsRoot: string, templateKey: PromptTemplateKey): string {
  const root = resolve(promptsRoot);
  const path = resolve(root, TEMPLATE_REGISTRY[templateKey]);
  if (path !== root && !path.startsWith(`${root}/`)) {
    throw new PromptTemplateError(
      "template_path_invalid",
      `Template path escapes prompts root: ${templateKey}`,
    );
  }

  return path;
}

function stringifyVariable(value: unknown): string {
  if (typeof value === "string") {
    return redactText(value);
  }

  return JSON.stringify(redactValue(value), null, 2);
}

function stripLeadingTemplateMetadata(template: string): string {
  const match = LEADING_HTML_COMMENT_PATTERN.exec(template);
  if (match === null || !match[1]?.includes("template_key:")) {
    return template;
  }

  return template.slice(match[0].length);
}

function assertNoSecretLikeContent(rendered: string): void {
  if (redactText(rendered) !== rendered) {
    throw new PromptTemplateError(
      "secret_like_content",
      "Rendered prompt contains secret-like content",
    );
  }

  for (const fixture of REDACTION_FIXTURES) {
    if (rendered.includes(fixture)) {
      throw new PromptTemplateError(
        "secret_like_content",
        "Rendered prompt contains a redaction fixture value",
      );
    }
  }
}

export function renderPromptTemplate(options: RenderPromptTemplateOptions): string {
  const promptsRoot = options.promptsRoot ?? defaultPromptsRoot;
  const variables = options.variables ?? {};
  const path = templatePath(promptsRoot, options.templateKey);
  let template: string;
  try {
    template = readFileSync(path, "utf8");
  } catch (error) {
    throw new PromptTemplateError(
      "template_not_found",
      error instanceof Error
        ? `Template not found for ${options.templateKey}: ${error.message}`
        : `Template not found for ${options.templateKey}`,
    );
  }

  const rendered = stripLeadingTemplateMetadata(template).replace(
    PLACEHOLDER_PATTERN,
    (placeholder, name: string) => {
      if (!Object.hasOwn(variables, name)) {
        throw new PromptTemplateError(
          "missing_variable",
          `Missing prompt template variable: ${name}`,
        );
      }

      return stringifyVariable(variables[name]);
    },
  );

  assertNoSecretLikeContent(rendered);

  return rendered;
}

export function getPromptTemplatePath(
  templateKey: PromptTemplateKey,
  promptsRoot = defaultPromptsRoot,
): string {
  return join(resolve(promptsRoot), TEMPLATE_REGISTRY[templateKey]);
}
