import { useUiText } from "@tutti/ui";
import {
  EmptyState,
  EmbeddedProjectLoading,
  TimelinePagePanel,
  type TimelinePagePanelProps,
} from "@tutti/ui";
import { FeishuDiagnosticDetails, type FeishuDiagnosticState } from "./FeishuDiagnosticDetails.js";

export type SupportingReadView<T> = {
  data?: T;
  error?: FeishuDiagnosticState;
  fetching: boolean;
  onRetry?: () => void;
};

export type FeishuSupportingPageViewProps = { read: SupportingReadView<TimelinePagePanelProps> };

function ReadFeedback({ read }: { read: SupportingReadView<unknown> }) {
  const t = useUiText();

  if (read.error !== undefined)
    return (
      <div className="embedded-project-refresh-message" role="status">
        {read.data === undefined ? null : (
          <p>{t("Showing the last loaded snapshot. It may be out of date.")}</p>
        )}
        <FeishuDiagnosticDetails
          diagnostic={read.error}
          onRetry={read.onRetry}
          retrying={read.fetching}
        />
      </div>
    );
  if (read.fetching)
    return (
      <p className="reference-content" role="status">
        {t("Updating…")}
      </p>
    );
  return null;
}

export function FeishuSupportingPageView(props: FeishuSupportingPageViewProps) {
  const t = useUiText();

  if (props.read.data === undefined) {
    return props.read.error ? (
      <EmptyState
        details={
          <FeishuDiagnosticDetails
            diagnostic={props.read.error}
            showMessage={false}
            onRetry={props.read.onRetry}
            retrying={props.read.fetching}
          />
        }
      >
        {props.read.error.messageSource
          ? t(props.read.error.messageSource)
          : props.read.error.message}
      </EmptyState>
    ) : (
      <EmbeddedProjectLoading label={t("Loading timeline…")} />
    );
  }
  const feedback = <ReadFeedback read={props.read} />;
  return (
    <>
      {feedback}
      <TimelinePagePanel
        {...props.read.data}
        presentation="sheet"
        empty={<EmptyState>{t("No timeline events yet.")}</EmptyState>}
      />
    </>
  );
}
