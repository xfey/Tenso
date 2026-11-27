import type { CompletedResult } from "@tutti/shared/schemas/api";

/** Presentation only: webpage generations and saved file snapshots keep their own contracts. */
export function artifactPresentation(input: {
  artifactStatus?: string | undefined;
  resultsEnabled: boolean;
  result: CompletedResult | null;
  resultPending: boolean;
  resultError: boolean;
  resultRequested: boolean;
  filesRequested: boolean;
  selectedFile?: string;
}) {
  const hasWeb = input.artifactStatus === "declared" || input.artifactStatus === "invalid";
  const hasFiles = (input.result?.files.length ?? 0) > 0;
  // An explicit result must finish resolving (or show its error), never silently fall back.
  const unresolvedResult = input.resultRequested && (input.resultPending || input.resultError);
  const showFiles =
    input.resultsEnabled &&
    (unresolvedResult ||
      input.selectedFile !== undefined ||
      (input.filesRequested && (hasFiles || input.result?.snapshot_available === false)) ||
      input.artifactStatus === "not_declared");
  return { kind: showFiles ? ("files" as const) : ("web" as const), hasWeb, hasFiles };
}
