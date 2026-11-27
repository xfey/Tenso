import { existsSync, lstatSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";

import type { ActivityRef, TaskId } from "@tutti/shared/ids";
import { redactAndTruncateText } from "@tutti/shared/utils";

import {
  ARTIFACT_MANIFEST_PATH,
  validateCandidateArtifact,
  type CandidateArtifactValidationFailure,
  type CandidateArtifactValidationResult,
  type ValidateCandidateArtifactOptions,
} from "../artifacts/index.js";
import { renderPromptTemplate } from "../prompt-templates/index.js";
import type { ProviderUsageRecorder } from "../provider-usage/index.js";
import {
  createOpenAiStructuredOutputClient,
  OpenAiStructuredOutputError,
  runOpenAiStructuredOutput,
  type OpenAiJsonSchema,
  type OpenAiStructuredOutputClient,
} from "../providers/openai/sdk-procedure-runner.js";
import {
  openAiCredentialAccess,
  type OpenAiCredentialAccess,
  type OpenAiExecutionConfig,
} from "../providers/openai/execution-access.js";
import type { RunDiffSummary } from "../workspace-ops/index.js";

export type ArtifactApplicabilityDecision = {
  decision: "artifact_required" | "not_applicable";
  reason: string;
};

export type ArtifactApplicabilityJudgeInput = {
  task: {
    title: string;
    goal: string;
    scope: string[];
  };
  candidate: {
    changed_paths: string[];
    diff_facts: string;
    repo_evidence: string[];
  };
};

export type ArtifactApplicabilityJudge = (
  input: ArtifactApplicabilityJudgeInput,
) => Promise<ArtifactApplicabilityDecision>;

export type ArtifactCandidateGateResult =
  | {
      status: "passed";
      disposition: "validated" | "not_applicable";
      reason: string;
    }
  | {
      status: "failed";
      correctable: boolean;
      failure: CandidateArtifactValidationFailure;
    };

export type RunArtifactCandidateGateOptions = OpenAiCredentialAccess & {
  repoRoot: string;
  task: ArtifactApplicabilityJudgeInput["task"];
  diff: RunDiffSummary;
  config: OpenAiExecutionConfig;
  promptsRoot?: string;
  baseEnv?: NodeJS.ProcessEnv;
  client?: OpenAiStructuredOutputClient;
  judge?: ArtifactApplicabilityJudge;
  validateCandidate?: (
    options: ValidateCandidateArtifactOptions,
  ) => Promise<CandidateArtifactValidationResult>;
  recordUsage?: ProviderUsageRecorder;
  activityRef?: ActivityRef;
  taskId?: TaskId;
};

const ARTIFACT_APPLICABILITY_OUTPUT_SCHEMA: OpenAiJsonSchema = {
  type: "object",
  required: ["decision", "reason"],
  additionalProperties: false,
  properties: {
    decision: { type: "string", enum: ["artifact_required", "not_applicable"] },
    reason: { type: "string", minLength: 1 },
  },
} as const;

const MAX_CHANGED_PATHS = 200;
const MAX_DIFF_FACT_CHARS = 4_000;
const MAX_EVIDENCE_ITEMS = 40;
const MAX_DIAGNOSTIC_CHARS = 8_000;
const VISUAL_TASK_PATTERN =
  /\b(page|website|web app|frontend|ui|dashboard|landing|preview|browser|spa|visuali[sz]ation|prototype)\b|页面|网站|网页|界面|预览|可视化|仪表盘|交互/iu;
const BROWSER_CHANGED_PATH_PATTERN =
  /(^|\/)(index\.html?|vite\.config\.[^/]+|next\.config\.[^/]+|astro\.config\.[^/]+|src\/(app|main|index)\.[jt]sx?|app\/.*page\.[jt]sx?|pages\/.*\.[jt]sx?|public\/.*|web\/.*)$/iu;
const DOC_EXTENSION_SET = new Set([".md", ".mdx"]);
const WEB_DEPENDENCIES = new Set([
  "@angular/core",
  "@sveltejs/kit",
  "@vitejs/plugin-react",
  "astro",
  "next",
  "nuxt",
  "react",
  "react-dom",
  "solid-js",
  "svelte",
  "vite",
  "vue",
]);

function isArtifactApplicabilityDecision(value: unknown): value is ArtifactApplicabilityDecision {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    (record.decision === "artifact_required" || record.decision === "not_applicable") &&
    typeof record.reason === "string" &&
    record.reason.trim().length > 0 &&
    Object.keys(record).length === 2
  );
}

function boundedChangedPaths(changedPaths: readonly string[]): string[] {
  return changedPaths.slice(0, MAX_CHANGED_PATHS).map((path) => redactAndTruncateText(path, 240));
}

function isDocsOnly(changedPaths: readonly string[]): boolean {
  return (
    changedPaths.length > 0 &&
    changedPaths.every((path) => {
      const name = basename(path).toLowerCase();
      return (
        name === "readme" || name.startsWith("readme.") || DOC_EXTENSION_SET.has(extname(name))
      );
    })
  );
}

function packageEvidence(repoRoot: string): string[] {
  const path = join(repoRoot, "package.json");
  if (!existsSync(path)) {
    return [];
  }
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024 * 1024) {
      return ["root package.json exists but is not readable as bounded JSON"];
    }
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return ["root package.json is not a JSON object"];
    }
    const record = parsed as Record<string, unknown>;
    const evidence: string[] = ["root package.json exists"];
    if (record.bin !== undefined) {
      evidence.push("root package.json declares a CLI bin entry");
    }
    const scriptNames =
      record.scripts !== null &&
      typeof record.scripts === "object" &&
      !Array.isArray(record.scripts)
        ? Object.keys(record.scripts).slice(0, 20)
        : [];
    if (scriptNames.length > 0) {
      evidence.push(`root package scripts: ${scriptNames.join(", ")}`);
    }
    const dependencyNames = [record.dependencies, record.devDependencies]
      .flatMap((dependencies) =>
        dependencies !== null && typeof dependencies === "object" && !Array.isArray(dependencies)
          ? Object.keys(dependencies as Record<string, unknown>)
          : [],
      )
      .filter((name) => WEB_DEPENDENCIES.has(name));
    if (dependencyNames.length > 0) {
      evidence.push(`browser framework dependencies: ${[...new Set(dependencyNames)].join(", ")}`);
    }
    return evidence;
  } catch {
    return ["root package.json exists but could not be parsed"];
  }
}

function repoEvidence(repoRoot: string): string[] {
  const evidence = packageEvidence(repoRoot);
  for (const path of [
    "index.html",
    "vite.config.ts",
    "vite.config.js",
    "next.config.js",
    "next.config.mjs",
    "astro.config.mjs",
    "src/App.tsx",
    "src/App.jsx",
    "src/main.tsx",
    "src/main.jsx",
  ]) {
    if (existsSync(join(repoRoot, path))) {
      evidence.push(`browser entry evidence: ${path}`);
    }
  }
  return evidence.slice(0, MAX_EVIDENCE_ITEMS);
}

function deterministicApplicability(options: {
  task: ArtifactApplicabilityJudgeInput["task"];
  changedPaths: readonly string[];
}): ArtifactApplicabilityDecision | null {
  const taskText = [options.task.title, options.task.goal, ...options.task.scope].join("\n");
  if (
    VISUAL_TASK_PATTERN.test(taskText) ||
    options.changedPaths.some((path) => BROWSER_CHANGED_PATH_PATTERN.test(path))
  ) {
    return {
      decision: "artifact_required",
      reason: "The task or candidate paths contain explicit browser-viewable application evidence.",
    };
  }
  if (isDocsOnly(options.changedPaths)) {
    return {
      decision: "not_applicable",
      reason: "The candidate only changes documentation files.",
    };
  }
  return null;
}

function createDefaultJudge(options: RunArtifactCandidateGateOptions): ArtifactApplicabilityJudge {
  const client =
    options.client ??
    createOpenAiStructuredOutputClient({
      ...openAiCredentialAccess(options),
      ...(options.config.api_base_url === undefined
        ? {}
        : { apiBaseUrl: options.config.api_base_url }),
      ...(options.config.organization_id === undefined
        ? {}
        : { organizationId: options.config.organization_id }),
      ...(options.config.openai_project_id === undefined
        ? {}
        : { openAiProjectId: options.config.openai_project_id }),
    });
  return async (input) => {
    const instructions = renderPromptTemplate({
      templateKey: "artifacts.applicability",
      ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
      variables: { applicability_input_json: input },
    });
    const result = await runOpenAiStructuredOutput({
      client,
      model: options.config.default_model,
      instructions,
      input: "Decide Artifact applicability and return only structured JSON.",
      schemaName: "artifact_applicability_output",
      schemaDescription: "Transient Artifact applicability decision for a completed candidate.",
      schema: ARTIFACT_APPLICABILITY_OUTPUT_SCHEMA,
      validate: isArtifactApplicabilityDecision,
    });
    if (result.usage !== undefined) {
      options.recordUsage?.({
        provider: "openai",
        source: "artifact_applicability",
        model: options.config.default_model,
        usage: result.usage,
        ...(options.activityRef === undefined ? {} : { activity_ref: options.activityRef }),
        ...(options.taskId === undefined ? {} : { task_id: options.taskId }),
      });
    }
    return result.output;
  };
}

function retryableJudgeFailure(error: unknown): boolean {
  return (
    (error instanceof OpenAiStructuredOutputError && error.retryable) ||
    (error !== null &&
      typeof error === "object" &&
      "retryable" in error &&
      (error as { retryable?: unknown }).retryable === true)
  );
}

async function judgeApplicability(
  judge: ArtifactApplicabilityJudge,
  input: ArtifactApplicabilityJudgeInput,
): Promise<ArtifactApplicabilityDecision> {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const result = await judge(input);
      if (!isArtifactApplicabilityDecision(result)) {
        throw new Error("Artifact applicability judge returned an invalid result");
      }
      return result;
    } catch (error) {
      if (attempt < 2 && retryableJudgeFailure(error)) {
        continue;
      }
      throw error;
    }
  }
  throw new Error("Artifact applicability judge did not return a decision");
}

function gateFailure(options: {
  reasonCode: CandidateArtifactValidationFailure["reason_code"];
  summary: string;
  guidance: string;
  source: CandidateArtifactValidationFailure["diagnostic"]["source"];
  detail: string;
  correctable: boolean;
}): ArtifactCandidateGateResult {
  const redacted = redactAndTruncateText(options.detail, MAX_DIAGNOSTIC_CHARS);
  return {
    status: "failed",
    correctable: options.correctable,
    failure: {
      reason_code: options.reasonCode,
      summary: options.summary,
      guidance: options.guidance,
      diagnostic: {
        source: options.source,
        text: redacted,
        truncated: redacted.length >= MAX_DIAGNOSTIC_CHARS,
      },
    },
  };
}

export async function runArtifactCandidateGate(
  options: RunArtifactCandidateGateOptions,
): Promise<ArtifactCandidateGateResult> {
  const validation = await (options.validateCandidate ?? validateCandidateArtifact)({
    repoRoot: options.repoRoot,
    ...(options.baseEnv === undefined ? {} : { baseEnv: options.baseEnv }),
  });
  if (validation.status === "valid") {
    return {
      status: "passed",
      disposition: "validated",
      reason: "The declared Artifact candidate passed validation.",
    };
  }
  if (validation.status === "invalid") {
    return { status: "failed", correctable: true, failure: validation.failure };
  }

  const deterministic = deterministicApplicability({
    task: options.task,
    changedPaths: options.diff.changed_paths,
  });
  const evidence = repoEvidence(options.repoRoot);
  let applicability = deterministic;
  if (applicability === null) {
    const input: ArtifactApplicabilityJudgeInput = {
      task: options.task,
      candidate: {
        changed_paths: boundedChangedPaths(options.diff.changed_paths),
        diff_facts: redactAndTruncateText(options.diff.summary, MAX_DIFF_FACT_CHARS),
        repo_evidence: evidence,
      },
    };
    try {
      // The built-in SDK runner owns its two-attempt budget; do not multiply it
      // by the injectable judge's separate fallback loop.
      applicability =
        options.judge === undefined
          ? await createDefaultJudge(options)(input)
          : await judgeApplicability(options.judge, input);
    } catch {
      return gateFailure({
        reasonCode: "artifact_applicability_failed",
        summary: "Tenso could not determine whether this candidate requires an Artifact.",
        guidance: "Retry when the Artifact applicability provider is available.",
        source: "applicability_judge",
        detail: "Artifact applicability could not be determined by the provider.",
        correctable: false,
      });
    }
  }

  if (applicability.decision === "not_applicable") {
    return {
      status: "passed",
      disposition: "not_applicable",
      reason: applicability.reason,
    };
  }
  return gateFailure({
    reasonCode: "artifact_manifest_missing",
    summary: "This candidate requires a browser-viewable Artifact but does not declare one.",
    guidance:
      "Create tutti.artifact.json using the strict static or server contract and make the preview usable.",
    source: "manifest_parser",
    detail: `Artifact applicability: ${applicability.reason}. ${ARTIFACT_MANIFEST_PATH} was not found in the candidate.`,
    correctable: true,
  });
}
