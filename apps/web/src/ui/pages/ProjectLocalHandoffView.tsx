import { ActionButton, QuietButton, ProjectLocalHandoffDialog, useUiText } from "@tutti/ui";
import type { ProjectCenterPageViewProps } from "./ProjectCenterPageView.js";

/** Shared browser-to-Console handoff; all capability and polling logic stays in the route. */
export function ProjectLocalHandoffView(
  props: Pick<
    ProjectCenterPageViewProps,
    | "localHandoffOpen"
    | "onLocalHandoffOpenChange"
    | "localHandoffStatus"
    | "connectionDiagnostic"
    | "onCopyLaunchCommand"
    | "localHandoffRetryHref"
    | "onLocalScopeSelect"
  >,
) {
  const t = useUiText();
  return (
    <ProjectLocalHandoffDialog
      open={props.localHandoffOpen}
      onOpenChange={props.onLocalHandoffOpenChange}
      status={props.localHandoffStatus}
      description={
        props.localHandoffStatus === "failed"
          ? t(
              "Connection was not completed. Allow local network access if prompted, or update Tenso and try again. Open Local Console is available as a fallback.{0}",
              {
                "0": props.connectionDiagnostic
                  ? t(" Diagnostic: {0}", { "0": props.connectionDiagnostic })
                  : "",
              },
            )
          : t(
              "Open Tenso when prompted. Allow this page to connect to your local network if your browser asks.",
            )
      }
      command="npm install -g @xfey/tenso && tenso"
      downloads={
        typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? (
          <div className="project-local-handoff-actions">
            <ActionButton asChild>
              <a href="https://tenso.work/desktop/Tenso-arm64.dmg">
                {t("Download for Apple Silicon")}
              </a>
            </ActionButton>
            <QuietButton asChild>
              <a href="https://tenso.work/desktop/Tenso-x64.dmg">{t("Intel Mac")}</a>
            </QuietButton>
            <p>{t("macOS 13.5 or later. Install Tenso, open it, then retry this connection.")}</p>
          </div>
        ) : undefined
      }
      onCopyCommand={props.onCopyLaunchCommand}
      retryHref={props.localHandoffRetryHref}
      onRetry={props.onLocalScopeSelect}
    />
  );
}
