import type {
  ContextSyncWorkflowOutput,
  FollowUpCheckWorkflowOutput,
  FollowUpCheckStructuredOutput,
  ProjectBriefRefreshWorkflowOutput,
  ReferenceFileSummaryStructuredOutput,
  ReferenceFileSummaryWorkflowOutput,
  ScratchpadRefreshWorkflowOutput,
  TaskCompileProposal,
  TaskCompileStructuredOutput,
  TaskCompileStructuredProposal,
  TaskCompileWorkflowOutput,
} from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function nonBlankString(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }

  return value;
}

function isTaskContract(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["goal", "scope"]) &&
    typeof value.goal === "string" &&
    isStringArray(value.scope)
  );
}

function isClarificationRequestPayload(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value.summary) &&
    isNonEmptyString(value.request) &&
    isOptionalString(value.title)
  );
}

function isContextSyncDocumentUpdate(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value.path) &&
    isNonEmptyString(value.content) &&
    hasExactKeys(value, ["content", "path"])
  );
}

export function isScratchpadRefreshWorkflowOutput(
  value: unknown,
): value is ScratchpadRefreshWorkflowOutput {
  if (!isRecord(value)) {
    return false;
  }

  if (value.decision === "ready") {
    const snapshot = value.scratchpad_snapshot;
    return (
      hasExactKeys(value, ["decision", "scratchpad_snapshot"]) &&
      isRecord(snapshot) &&
      typeof snapshot.topic === "string" &&
      typeof snapshot.background_summary === "string" &&
      isStringArray(snapshot.current_consensus) &&
      isStringArray(snapshot.open_questions) &&
      isStringArray(snapshot.task_changes)
    );
  }

  return (
    value.decision === "needs_human" &&
    hasExactKeys(value, ["decision", "request_payload"]) &&
    isRecord(value.request_payload) &&
    isNonEmptyString(value.request_payload.summary) &&
    isNonEmptyString(value.request_payload.request)
  );
}

export function isScratchpadRefreshStructuredOutput(
  value: unknown,
): value is { result: ScratchpadRefreshWorkflowOutput } {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["result"]) &&
    isScratchpadRefreshWorkflowOutput(value.result)
  );
}

function isTaskCompileProposal(value: unknown): value is TaskCompileProposal {
  if (!isRecord(value) || !Array.isArray(value.modules) || !Array.isArray(value.tasks)) {
    return false;
  }

  const moduleKeys = new Set<string>();
  for (const module of value.modules) {
    if (
      !isRecord(module) ||
      !hasExactKeys(module, ["name", "temp_key"]) ||
      !isNonEmptyString(module.temp_key) ||
      !isNonEmptyString(module.name)
    ) {
      return false;
    }
    moduleKeys.add(module.temp_key);
  }

  for (const task of value.tasks) {
    if (!isRecord(task)) {
      return false;
    }
    const moduleTempKey = isOptionalString(task.module_temp_key)
      ? nonBlankString(task.module_temp_key)
      : undefined;
    const existingModuleKey = isOptionalString(task.existing_module_key)
      ? nonBlankString(task.existing_module_key)
      : undefined;
    const expectedKeys =
      moduleTempKey === undefined && existingModuleKey !== undefined
        ? ["contract", "existing_module_key", "summary", "title"]
        : moduleTempKey !== undefined && existingModuleKey === undefined
          ? ["contract", "module_temp_key", "summary", "title"]
          : [];
    if (
      expectedKeys.length === 0 ||
      !hasExactKeys(task, expectedKeys) ||
      !isOptionalString(task.module_temp_key) ||
      !isOptionalString(task.existing_module_key) ||
      !isNonEmptyString(task.title) ||
      typeof task.summary !== "string" ||
      !isTaskContract(task.contract)
    ) {
      return false;
    }
    if (
      (moduleTempKey === undefined && existingModuleKey === undefined) ||
      (moduleTempKey !== undefined && existingModuleKey !== undefined)
    ) {
      return false;
    }
    if (moduleTempKey !== undefined && !moduleKeys.has(moduleTempKey)) {
      return false;
    }
  }

  return true;
}

export function isTaskCompileWorkflowOutput(value: unknown): value is TaskCompileWorkflowOutput {
  if (!isRecord(value)) {
    return false;
  }

  if (value.decision === "ready") {
    return hasExactKeys(value, ["decision", "proposal"]) && isTaskCompileProposal(value.proposal);
  }

  return (
    value.decision === "needs_human" &&
    hasExactKeys(value, ["clarification_request_payload", "decision"]) &&
    isClarificationRequestPayload(value.clarification_request_payload)
  );
}

function isTaskCompileModuleRef(
  value: unknown,
  moduleKeys: Set<string>,
): value is TaskCompileStructuredProposal["tasks"][number]["module_ref"] {
  if (!isRecord(value) || !hasExactKeys(value, ["key", "kind"]) || !isNonEmptyString(value.key)) {
    return false;
  }

  if (value.kind === "new") {
    return moduleKeys.has(value.key);
  }

  return value.kind === "existing";
}

function isTaskCompileStructuredProposal(value: unknown): value is TaskCompileStructuredProposal {
  if (!isRecord(value) || !Array.isArray(value.modules) || !Array.isArray(value.tasks)) {
    return false;
  }

  const moduleKeys = new Set<string>();
  for (const module of value.modules) {
    if (
      !isRecord(module) ||
      !hasExactKeys(module, ["name", "temp_key"]) ||
      !isNonEmptyString(module.temp_key) ||
      !isNonEmptyString(module.name)
    ) {
      return false;
    }
    moduleKeys.add(module.temp_key);
  }

  for (const task of value.tasks) {
    if (
      !isRecord(task) ||
      !hasExactKeys(task, ["goal", "module_ref", "scope", "title"]) ||
      !isTaskCompileModuleRef(task.module_ref, moduleKeys) ||
      !isNonEmptyString(task.title) ||
      !isNonEmptyString(task.goal) ||
      !isStringArray(task.scope)
    ) {
      return false;
    }
  }

  return true;
}

function isTaskCompileStructuredResult(
  value: unknown,
): value is TaskCompileStructuredOutput["result"] {
  if (!isRecord(value)) {
    return false;
  }

  if (hasExactKeys(value, ["proposal"])) {
    return isTaskCompileStructuredProposal(value.proposal);
  }

  return (
    hasExactKeys(value, ["clarification_request_payload"]) &&
    isClarificationRequestPayload(value.clarification_request_payload)
  );
}

export function isTaskCompileStructuredOutput(
  value: unknown,
): value is TaskCompileStructuredOutput {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["result"]) &&
    isTaskCompileStructuredResult(value.result)
  );
}

export function isContextSyncWorkflowOutput(value: unknown): value is ContextSyncWorkflowOutput {
  if (!isRecord(value) || typeof value.summary !== "string") {
    return false;
  }

  return (
    hasExactKeys(value, ["summary", "updates"]) &&
    Array.isArray(value.updates) &&
    value.updates.every(isContextSyncDocumentUpdate)
  );
}

export function isProjectBriefRefreshWorkflowOutput(
  value: unknown,
): value is ProjectBriefRefreshWorkflowOutput {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "principles_summary",
      "product_summary",
      "structure_summary",
      "tech_summary",
    ]) &&
    typeof value.product_summary === "string" &&
    typeof value.tech_summary === "string" &&
    typeof value.structure_summary === "string" &&
    typeof value.principles_summary === "string"
  );
}

export function isReferenceFileSummaryWorkflowOutput(
  value: unknown,
): value is ReferenceFileSummaryWorkflowOutput {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["decision", "read_paths", "summary", "unavailable_reason"]) ||
    typeof value.summary !== "string" ||
    typeof value.unavailable_reason !== "string" ||
    !isStringArray(value.read_paths)
  ) {
    return false;
  }

  if (value.decision === "summarized") {
    return value.summary.trim().length > 0 && value.unavailable_reason === "";
  }

  return value.decision === "unavailable" && value.unavailable_reason.trim().length > 0;
}

export function isReferenceFileSummaryStructuredOutput(
  value: unknown,
): value is ReferenceFileSummaryStructuredOutput {
  if (!isRecord(value) || !isRecord(value.result) || !hasExactKeys(value, ["result"])) {
    return false;
  }

  const branchKeys = Object.keys(value.result);
  if (branchKeys.length !== 1) {
    return false;
  }

  if ("summarized" in value.result) {
    const summarized = value.result.summarized;
    return (
      isRecord(summarized) &&
      hasExactKeys(summarized, ["summary"]) &&
      isNonEmptyString(summarized.summary)
    );
  }

  if ("unavailable" in value.result) {
    const unavailable = value.result.unavailable;
    return (
      isRecord(unavailable) &&
      hasExactKeys(unavailable, ["reason"]) &&
      isNonEmptyString(unavailable.reason)
    );
  }

  return false;
}

function isSummaryRecord(
  value: unknown,
  options?: { requireNonEmpty?: boolean },
): value is {
  summary: string;
} {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["summary"]) &&
    (options?.requireNonEmpty === true
      ? isNonEmptyString(value.summary)
      : typeof value.summary === "string")
  );
}

export function isFollowUpCheckStructuredOutput(
  value: unknown,
): value is FollowUpCheckStructuredOutput {
  if (!isRecord(value) || !isRecord(value.result) || !hasExactKeys(value, ["result"])) {
    return false;
  }

  const branchKeys = Object.keys(value.result);
  if (branchKeys.length !== 1) {
    return false;
  }

  if ("resume" in value.result) {
    return isSummaryRecord(value.result.resume);
  }

  if ("needs_more_input" in value.result) {
    return isClarificationRequestPayload(value.result.needs_more_input);
  }

  if ("requires_retasking" in value.result) {
    return isSummaryRecord(value.result.requires_retasking, { requireNonEmpty: true });
  }

  return false;
}

export function isFollowUpCheckWorkflowOutput(
  value: unknown,
): value is FollowUpCheckWorkflowOutput {
  if (!isRecord(value) || typeof value.summary !== "string") {
    return false;
  }

  if (value.decision === "resume") {
    return hasExactKeys(value, ["decision", "summary"]);
  }

  if (value.decision === "needs_more_input") {
    return (
      hasExactKeys(value, ["clarification_request_payload", "decision", "summary"]) &&
      isClarificationRequestPayload(value.clarification_request_payload)
    );
  }

  return (
    value.decision === "requires_retasking" &&
    hasExactKeys(value, ["decision", "summary"]) &&
    isNonEmptyString(value.summary)
  );
}
