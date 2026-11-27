import { UserLanguageSelect } from "../user-language-select.js";
import { useUiText } from "@tutti/ui";
import {
  EmbeddedProjectSurface,
  EmbeddedConnectionForm,
  EmptyState,
  EmbeddedProjectLoading,
} from "@tutti/ui";
import { TuttiProductBrand } from "../brand.js";
import { FeishuDiagnosticDetails, type FeishuDiagnosticState } from "./FeishuDiagnosticDetails.js";

export function FeishuConnectionPageView({
  loading,
  pending,
  unbound,
  value,
  canSubmit,
  error,
  onChange,
  onConnect,
  onRefresh,
}: {
  loading: boolean;
  pending: boolean;
  unbound: boolean;
  value: string;
  canSubmit: boolean;
  error?: FeishuDiagnosticState;
  onChange: (value: string) => void;
  onConnect: () => void;
  onRefresh: () => void;
}) {
  const t = useUiText();

  const feedback =
    error === undefined ? undefined : (
      <FeishuDiagnosticDetails
        diagnostic={error}
        onRetry={onRefresh}
        retrying={loading || pending}
      />
    );
  return (
    <EmbeddedProjectSurface
      options={<UserLanguageSelect />}
      brand={<TuttiProductBrand label="Tenso" />}
      projectName={t("Connect Tenso")}
      showProjectName={false}
      refreshing={loading || pending}
      onRefresh={onRefresh}
    >
      {loading ? (
        <EmbeddedProjectLoading label={t("Loading…")} />
      ) : unbound ? (
        <EmbeddedConnectionForm
          value={value}
          pending={pending}
          canSubmit={canSubmit}
          onChange={onChange}
          onSubmit={onConnect}
          feedback={feedback}
        />
      ) : (
        <EmptyState details={feedback}>{t("Connection entry unavailable.")}</EmptyState>
      )}
    </EmbeddedProjectSurface>
  );
}
