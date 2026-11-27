import { useUiText } from "@tutti/ui";
import { EmbeddedProjectDiagnosticDetails } from "@tutti/ui";

export type FeishuDiagnosticState = {
  message: string;
  messageSource?: string;
  diagnosticId: string;
  webRelease: string;
  stage: string;
  errorKind: string;
  httpStatus?: number;
  reasonCode?: string;
  platformStage?: string;
  platformCode?: number;
};

export function FeishuDiagnosticDetails({
  diagnostic,
  showMessage = true,
  onRetry,
  retrying,
}: {
  diagnostic: FeishuDiagnosticState;
  showMessage?: boolean;
  onRetry?: (() => void) | undefined;
  retrying?: boolean | undefined;
}) {
  const t = useUiText();

  const rows = [
    [t("Diagnostic ID"), diagnostic.diagnosticId],
    [t("Web release"), diagnostic.webRelease],
    [t("Stage"), diagnostic.stage],
    [
      t("Request"),
      diagnostic.stage === "document_input_validation"
        ? t("Local validation (not sent)")
        : undefined,
    ],
    [t("Error kind"), diagnostic.errorKind],
    [t("HTTP status"), diagnostic.httpStatus?.toString()],
    [t("Reason code"), diagnostic.reasonCode],
    [t("Platform stage"), diagnostic.platformStage],
    [t("Platform code"), diagnostic.platformCode?.toString()],
  ].filter((row): row is [string, string] => row[1] !== undefined);
  return (
    <EmbeddedProjectDiagnosticDetails
      key={diagnostic.diagnosticId}
      {...(showMessage
        ? { message: diagnostic.messageSource ? t(diagnostic.messageSource) : diagnostic.message }
        : {})}
      diagnosticId={diagnostic.diagnosticId}
      onRetry={onRetry}
      retrying={retrying}
      rows={rows.slice(1)}
      onCopy={() =>
        navigator.clipboard.writeText(
          [diagnostic.message, ...rows.map(([label, value]) => `${label}: ${value}`)].join("\n"),
        )
      }
    />
  );
}
