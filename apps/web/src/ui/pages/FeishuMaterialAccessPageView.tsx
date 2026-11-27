import { UserLanguageSelect } from "../user-language-select.js";
import { useUiText } from "@tutti/ui";
import {
  ActionButton,
  EmbeddedProjectSurface,
  EmptyState,
  EmbeddedProjectLoading,
} from "@tutti/ui";
import type { ReferenceAuthorization } from "@tutti/shared/schemas/api";
import { TuttiProductBrand } from "../brand.js";
import { FeishuDiagnosticDetails, type FeishuDiagnosticState } from "./FeishuDiagnosticDetails.js";

export function FeishuMaterialAccessPageView({
  access,
  loading,
  pending,
  error,
  onAuthorize,
  onRefresh,
  onProject,
}: {
  access?: ReferenceAuthorization;
  loading: boolean;
  pending: boolean;
  error?: FeishuDiagnosticState;
  onAuthorize: () => void;
  onRefresh: () => void;
  onProject: () => void;
}) {
  const t = useUiText();

  return (
    <EmbeddedProjectSurface
      options={<UserLanguageSelect />}
      brand={<TuttiProductBrand label={t("Back to project")} onClick={onProject} />}
      projectName={t("Document access")}
      onRefresh={onRefresh}
      refreshing={loading || pending}
    >
      {loading ? (
        <EmbeddedProjectLoading label={t("Loading…")} />
      ) : error ? (
        <EmptyState
          details={
            <FeishuDiagnosticDetails
              diagnostic={error}
              onRetry={onRefresh}
              retrying={loading || pending}
            />
          }
        >
          {t("Document access unavailable.")}
        </EmptyState>
      ) : (
        <EmptyState
          details={
            access?.status === "pending" ? (
              <ActionButton disabled={pending} onClick={onAuthorize}>
                {pending ? t("Authorizing…") : t("Authorize document access")}
              </ActionButton>
            ) : undefined
          }
        >
          {access?.status === "authorized"
            ? t("Returning to project…")
            : access?.status === "expired"
              ? t("This access request expired. Ask Tenso to try reading again.")
              : t("Tenso needs the project owner's permission to read the requested material.")}
        </EmptyState>
      )}
    </EmbeddedProjectSurface>
  );
}
