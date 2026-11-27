import type { UiTranslator } from "@tutti/shared/i18n";

// Only Host-owned telemetry phrases are UI copy. Paths and tool names stay opaque.
const fixedDetails = new Set([
  "Analyzing the task",
  "Searching the codebase",
  "Reading project files",
  "Planning the next change",
  "Editing project files",
  "Running project checks",
  "Running a project command",
  "Using a project tool",
  "Waiting for approval",
  "Preparing the result",
  "Reading project context",
  "Running project tests",
  "Interpreting test results",
  "Evaluating type-check results",
  "Evaluating code-quality results",
  "Building the project",
  "Evaluating the build result",
  "Evaluating check results",
  "Interpreting search results",
  "Understanding project context",
  "Evaluating command output",
  "Reviewing changes",
  "Inspecting a project visual",
  "Evaluating the project visual",
  "Searching the web",
  "Interpreting web search results",
  "Coordinating a sub-agent",
  "Evaluating the sub-agent result",
  "Generating an image",
  "Evaluating the generated image",
  "Evaluating tool output",
  "Checking types for the project",
  "Checking code quality for the project",
]);

const detailPrefixes = [
  ["Running tests for ", "Running tests for {target}"],
  ["Checking types for ", "Checking types for {target}"],
  ["Checking code quality for ", "Checking code quality for {target}"],
  ["Building ", "Building {target}"],
  ["Searching in ", "Searching in {target}"],
  ["Reading ", "Reading {target}"],
  ["Understanding ", "Understanding {target}"],
  ["Editing ", "Editing {target}"],
  ["Inspecting ", "Inspecting {target}"],
  ["Using ", "Using {target}"],
] as const;

export function runtimeActionDetailText(detail: string, t: UiTranslator): string {
  if (fixedDetails.has(detail)) return t(detail);
  for (const [prefix, source] of detailPrefixes) {
    if (detail.startsWith(prefix) && detail.length > prefix.length) {
      return t(source, { target: detail.slice(prefix.length) });
    }
  }
  // Unknown future Host detail remains untouched, never translated as user/model prose.
  return detail;
}
