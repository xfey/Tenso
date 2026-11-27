import { useUiText } from "../failure-notice.js";
import { useEffect, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";

import { cn } from "../../utils/index.js";
import { QuietButton } from "../button.js";
import { OverflowMenu } from "../overflow-menu.js";
import { SegmentedNavigation } from "../segmented-navigation.js";

export type EmbeddedProjectTab = "project" | "work" | "artifacts" | "timeline";

export type EmbeddedProjectSurfaceProps = Omit<ComponentPropsWithoutRef<"main">, "title"> & {
  brand: ReactNode;
  projectName: string;
  showProjectName?: boolean;
  meta?: ReactNode;
  actions?: ReactNode;
  options?: ReactNode;
  activeTab?: EmbeddedProjectTab;
  refreshing?: boolean;
  onSelectTab?: (tab: EmbeddedProjectTab) => void;
  onRefresh?: () => void;
  children: ReactNode;
};

export function EmbeddedProjectSurface({
  brand,
  projectName,
  showProjectName = true,
  meta,
  actions,
  options,
  activeTab,
  refreshing = false,
  onSelectTab,
  onRefresh,
  children,
  className,
  ...props
}: EmbeddedProjectSurfaceProps) {
  const t = useUiText();
  const [scrollState, setScrollState] = useState({ tab: activeTab, scrolled: false });
  useEffect(() => setScrollState({ tab: activeTab, scrolled: false }), [activeTab]);

  return (
    <main className={cn("embedded-project-page", className)} {...props}>
      <section className="embedded-project-surface">
        <div
          className={cn(
            "embedded-project-top",
            scrollState.tab === activeTab && scrollState.scrolled && "is-scrolled",
          )}
        >
          <header className="embedded-project-header">
            <div className="embedded-project-brand">{brand}</div>
            {!showProjectName && meta === undefined ? null : (
              <div className="embedded-project-identity">
                {showProjectName ? <h1>{projectName}</h1> : null}
                {meta === undefined ? null : <p>{meta}</p>}
              </div>
            )}
            {actions === undefined && options === undefined && onRefresh === undefined ? null : (
              <div className="embedded-project-actions">
                {options === undefined && onRefresh === undefined ? null : (
                  <OverflowMenu label={t("More options")} key={activeTab}>
                    {(close) => (
                      <>
                        {options === undefined ? null : (
                          <div className="overflow-menu-field">
                            <span>{t("Language")}</span>
                            {options}
                          </div>
                        )}
                        {onRefresh === undefined ? null : (
                          <QuietButton
                            aria-label={refreshing ? t("Refreshing project") : t("Refresh project")}
                            className="embedded-project-refresh"
                            disabled={refreshing}
                            onClick={() => {
                              close();
                              onRefresh();
                            }}
                            type="button"
                          >
                            {refreshing ? (
                              <LoaderCircle aria-hidden="true" className="is-spinning" />
                            ) : (
                              <RefreshCw aria-hidden="true" />
                            )}
                            <span>
                              {refreshing ? t("Refreshing project") : t("Refresh project")}
                            </span>
                          </QuietButton>
                        )}
                      </>
                    )}
                  </OverflowMenu>
                )}
                {actions}
              </div>
            )}
          </header>
          {activeTab === undefined ? null : (
            <SegmentedNavigation
              className="embedded-project-tabs"
              label={t("Project sections")}
              value={activeTab}
              items={[
                { value: "project", label: t("Project") },
                { value: "work", label: t("Tasks") },
                { value: "artifacts", label: t("Artifacts") },
                { value: "timeline", label: t("Timeline") },
              ]}
              onSelect={onSelectTab}
            />
          )}
        </div>
        <div
          className="embedded-project-body"
          onScrollCapture={(event) => {
            if (event.target instanceof HTMLElement) {
              const scrolled = event.target.scrollTop > 0;
              setScrollState((current) =>
                current.tab === activeTab && current.scrolled === scrolled
                  ? current
                  : { tab: activeTab, scrolled },
              );
            }
          }}
        >
          {children}
        </div>
      </section>
    </main>
  );
}

export function EmbeddedProjectLoading({ label }: { label: string }) {
  return (
    <div className="embedded-project-loading" role="status">
      <LoaderCircle aria-hidden="true" className="is-spinning" />
      <span>{label}</span>
    </div>
  );
}

/** Receives safe display fields only. Clipboard access stays with the caller. */
export function EmbeddedProjectDiagnosticDetails({
  message,
  diagnosticId,
  rows,
  onCopy,
  onRetry,
  retrying = false,
}: {
  message?: string;
  diagnosticId: string;
  rows: Array<[string, string]>;
  onCopy: () => Promise<void>;
  onRetry?: (() => void) | undefined;
  retrying?: boolean | undefined;
}) {
  const t = useUiText();

  const [copyState, setCopyState] = useState<"idle" | "pending" | "copied" | "failed">("idle");
  return (
    <div className="embedded-project-diagnostic">
      {message === undefined ? null : <p>{message}</p>}
      {onRetry ? (
        <QuietButton type="button" disabled={retrying} onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          <span>{t("Retry")}</span>
        </QuietButton>
      ) : null}
      <details>
        <summary>{t("Diagnostic details")}</summary>
        <p className="embedded-project-diagnostic-id">
          {t("Diagnostic ID")} <code>{diagnosticId}</code>
        </p>
        <dl aria-label={t("Feishu diagnostic details")}>
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <QuietButton
          type="button"
          disabled={copyState === "pending"}
          onClick={() => {
            setCopyState("pending");
            void Promise.resolve()
              .then(onCopy)
              .then(
                () => setCopyState("copied"),
                () => setCopyState("failed"),
              );
          }}
        >
          {t("Copy diagnostics")}
        </QuietButton>
        <span aria-live="polite">
          {copyState === "copied"
            ? t("Copied.")
            : copyState === "failed"
              ? t("Copy unavailable. Select and copy the details above.")
              : null}
        </span>
      </details>
    </div>
  );
}
