import { ActionButton, QuietButton } from "../button.js";
import { useUiText } from "../failure-notice.js";
import { ProductEntryDialog } from "./index.js";

export type AppUpdateState = {
  stage:
    | "none"
    | "checking"
    | "current"
    | "available"
    | "downloading"
    | "extracting"
    | "ready"
    | "waiting"
    | "installing"
    | "error"
    | "unsupported";
  visible?: boolean;
  can_cancel?: boolean;
  version?: string;
  progress?: number;
};

/** Shared product styling; native Sparkle remains the source of update state. */
export function AppUpdateDialog({
  state,
  pending,
  onClose,
  onCancel,
  onContinue,
}: {
  state: AppUpdateState;
  pending: boolean;
  onClose: () => void;
  onCancel: () => void;
  onContinue: () => void;
}) {
  const t = useUiText();
  const label = {
    none: "Check for updates",
    checking: "Checking for updates…",
    current: "Tenso is up to date.",
    available: "An update is available.",
    downloading: "Downloading update…",
    extracting: "Preparing update…",
    ready: "Ready to restart.",
    waiting: "Tenso will update after the current work finishes.",
    installing: "Updating Tenso…",
    error: "Could not update Tenso. Please try again.",
    unsupported: "No compatible update is available for this Mac.",
  }[state.stage];
  const progressing = ["checking", "downloading", "extracting", "installing"].includes(state.stage);
  const action =
    state.stage === "ready"
      ? "Restart and update"
      : state.stage === "available"
        ? "Download update"
        : ["none", "error"].includes(state.stage)
          ? "Try again"
          : null;
  return (
    <ProductEntryDialog
      open={state.visible === true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("Update Tenso")}
      className="app-update-dialog"
    >
      <div className="app-update-content">
        {state.version ? <p className="app-update-version">Tenso {state.version}</p> : null}
        <p role="status" className="app-update-status">
          {t(label)}
        </p>
        {progressing ? (
          <div
            className={`preparation-progress-track app-update-progress${state.progress === undefined ? " is-indeterminate" : ""}`}
            role="progressbar"
            aria-label={t(label)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={state.progress}
          >
            <span
              style={
                state.progress === undefined
                  ? undefined
                  : { width: `${Math.min(100, Math.max(0, state.progress))}%` }
              }
            />
          </div>
        ) : null}
        <div className="app-update-actions">
          {state.can_cancel ? (
            <QuietButton disabled={pending} onClick={onCancel}>
              {t("Cancel")}
            </QuietButton>
          ) : null}
          {action ? (
            <ActionButton disabled={pending} onClick={onContinue}>
              {t(action)}
            </ActionButton>
          ) : null}
          {["current", "unsupported"].includes(state.stage) ? (
            <QuietButton onClick={onClose}>{t("Done")}</QuietButton>
          ) : null}
        </div>
      </div>
    </ProductEntryDialog>
  );
}
