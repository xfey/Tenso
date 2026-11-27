import { useUiText } from "../failure-notice.js";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ComponentPropsWithoutRef, ReactNode, Ref } from "react";
import { MonitorPlay } from "lucide-react";

import { cn } from "../../utils/index.js";
import { EmptyState, type EmptyStateTone } from "../feedback.js";
import { IconTile } from "../panel.js";
import { TaskTag, type TaskStatus } from "../status.js";
import { DesktopViewSwitch } from "../layout/desktop.js";

/** Size selection only; never remounts the preview or acquires a session. */
export function ArtifactViewportControl(props: {
  value: "desktop" | "phone";
  onValueChange: (value: "desktop" | "phone") => void;
}) {
  const t = useUiText();

  return (
    <DesktopViewSwitch
      label={t("Preview size")}
      value={props.value}
      items={[
        { value: "desktop", label: t("Desktop"), onSelect: () => props.onValueChange("desktop") },
        { value: "phone", label: t("Mobile"), onSelect: () => props.onValueChange("phone") },
      ]}
    />
  );
}

export type ArtifactPanelState =
  | {
      status: "loading";
    }
  | {
      status: "not_declared";
    }
  | {
      status: "invalid";
      message: string;
    }
  | {
      status: "updating";
    }
  | {
      status: "declared";
      title: string;
      previewStatus: "ready" | "starting" | "idle" | "failed";
      previewUrl?: string;
      errorMessage?: string;
    };

export type ArtifactsPanelProps = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  state: ArtifactPanelState;
  presentation?: "panel" | "preview";
  /** Fixed phone width for embedded previews; does not change the preview session. */
  viewport?: "responsive" | "phone";
  error?: string | null;
  empty?: ReactNode;
  emptyWatermark?: ReactNode;
  headerAction?: ReactNode;
  iframeRef?: Ref<HTMLIFrameElement>;
  onPreviewLoad?: () => void;
};

function statusTagForState(
  state: ArtifactPanelState,
  t: UiTranslator = englishText,
): { status: TaskStatus; label: string } | null {
  if (state.status === "loading") {
    return { status: "running", label: t("Loading") };
  }
  if (state.status === "not_declared") {
    return { status: "todo", label: t("No artifact") };
  }
  if (state.status === "invalid") {
    return { status: "failed", label: t("Invalid") };
  }
  if (state.status === "updating") {
    return { status: "running", label: t("Updating") };
  }
  if (state.previewStatus === "ready") {
    return null;
  }
  if (state.previewStatus === "starting") {
    return { status: "running", label: t("Starting") };
  }
  if (state.previewStatus === "failed") {
    return { status: "failed", label: t("Failed") };
  }

  return { status: "todo", label: t("Idle") };
}

function ArtifactPreview({
  state,
  empty,
  emptyWatermark,
  iframeRef,
  onPreviewLoad,
}: {
  state: ArtifactPanelState;
  empty?: ReactNode;
  emptyWatermark?: ReactNode;
  iframeRef?: Ref<HTMLIFrameElement>;
  onPreviewLoad?: () => void;
}) {
  const t = useUiText();

  if (
    state.status === "declared" &&
    state.previewStatus === "ready" &&
    state.previewUrl !== undefined
  ) {
    return (
      <iframe
        className="artifact-iframe"
        src={state.previewUrl}
        title={t("{0} artifact preview", { "0": state.title })}
        sandbox="allow-scripts allow-forms allow-same-origin"
        referrerPolicy="no-referrer"
        ref={iframeRef}
        onLoad={onPreviewLoad}
      />
    );
  }

  let message: string;
  let tone: EmptyStateTone = "neutral";
  if (state.status === "loading") {
    message = t("Loading artifact");
  } else if (state.status === "updating") {
    message = t("Artifact is updating");
  } else if (state.status === "not_declared") {
    message = t("No artifact");
  } else if (state.status === "invalid") {
    tone = "error";
    message = t("Invalid artifact. {0}", { "0": state.message });
  } else if (state.previewStatus === "starting") {
    message = t("Preview is starting");
  } else if (state.previewStatus === "failed") {
    tone = "error";
    message = state.errorMessage ?? t("Preview failed");
  } else {
    message = t("Preview is idle");
  }

  return (
    <div className="artifact-empty-preview" role={state.status === "invalid" ? "alert" : undefined}>
      {empty ?? (
        <EmptyState tone={tone} watermark={emptyWatermark}>
          {message}
        </EmptyState>
      )}
    </div>
  );
}

export function ArtifactsPanel({
  state,
  presentation = "panel",
  viewport = "responsive",
  error = null,
  empty,
  emptyWatermark,
  headerAction,
  iframeRef,
  onPreviewLoad,
  className,
  ...props
}: ArtifactsPanelProps) {
  const t = useUiText();

  const previewState: ArtifactPanelState =
    error === null ? state : { status: "invalid", message: error };
  const statusTag = statusTagForState(previewState, t);
  return (
    <section
      className={cn(
        "panel artifacts-panel",
        presentation === "preview" && "is-frameless",
        viewport === "phone" && "is-phone-preview",
        className,
      )}
      aria-label={t("Artifacts")}
      {...props}
    >
      {presentation === "preview" ? null : (
        <div className="panel-header">
          <div className="panel-title">
            <IconTile icon={<MonitorPlay aria-hidden="true" />} />
            <h3>{t("Artifacts")}</h3>
          </div>
          <div className="panel-actions">
            {headerAction}
            {statusTag === null ? null : (
              <TaskTag status={statusTag.status}>{statusTag.label}</TaskTag>
            )}
          </div>
        </div>
      )}

      <div className="artifact-board-body">
        <div className="artifact-preview-frame" aria-label={t("Current artifact")}>
          <ArtifactPreview
            state={previewState}
            empty={empty}
            emptyWatermark={emptyWatermark}
            {...(iframeRef === undefined ? {} : { iframeRef })}
            {...(onPreviewLoad === undefined ? {} : { onPreviewLoad })}
          />
        </div>
      </div>
    </section>
  );
}
