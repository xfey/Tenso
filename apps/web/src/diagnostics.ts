import {
  isKnownActionFailureCode,
  type ActionFailureFacts,
  type ActionFailureContext,
} from "@tutti/shared/utils";

type Diagnostic = {
  at: string;
  context: ActionFailureContext;
  code?: string;
  status?: number;
  diagnostic_id?: string;
};
const recent: Diagnostic[] = [];
/** Memory only. No URLs, account identifiers, paths, error messages or project content. */
export function recordDiagnostic(
  facts: ActionFailureFacts,
  context: ActionFailureContext = "request",
) {
  const entry: Diagnostic = {
    at: new Date().toISOString(),
    context,
    ...(isKnownActionFailureCode(facts.code) ? { code: facts.code } : {}),
    ...(Number.isInteger(facts.status) && facts.status! >= 400 && facts.status! <= 599
      ? { status: facts.status }
      : {}),
    ...(facts.diagnosticId &&
    /^(?:fdiag_[a-f0-9]{32}|(?:evt|wf|req)_[A-Z0-9]{26})$/u.test(facts.diagnosticId)
      ? { diagnostic_id: facts.diagnosticId }
      : {}),
  };
  if (!entry.code && !entry.status && !entry.diagnostic_id) return;
  recent.push(entry);
  if (recent.length > 20) recent.shift();
}

export function diagnosticSummary(input: {
  version?: string | undefined;
  build?: string | undefined;
  language: string;
}) {
  const safeVersion = (value?: string) =>
    value && /^[0-9]+(?:\.[0-9]+){0,3}(?:-[a-z0-9.-]+)?$/u.test(value) ? value : undefined;
  return JSON.stringify(
    {
      product: "Tenso",
      version: safeVersion(input.version),
      build: safeVersion(input.build),
      language: ["en", "zh-Hans", "system"].includes(input.language) ? input.language : "system",
      recent_errors: recent.slice(),
    },
    null,
    2,
  );
}
export function clearDiagnostics() {
  recent.length = 0;
}
