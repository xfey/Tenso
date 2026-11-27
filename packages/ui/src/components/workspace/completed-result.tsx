import { ArrowLeft, Download, LoaderCircle, Files, FileText } from "lucide-react";
import type { CompletedResult } from "@tutti/shared/schemas/api";
import { useUiText } from "../failure-notice.js";
import { EmptyState } from "../feedback.js";
import { MarkdownMessageContent } from "./messages.js";

export type ArtifactFilesViewProps = {
  result: CompletedResult | null;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  loadMoreFailed?: boolean;
  fileUrl: (path: string) => string;
  onSelect: (path: string) => void;
  onDownload?: (path: string) => void;
  downloadPending?: boolean;
  downloadError?: string;
  selectedPath?: string;
  preview?: { text?: string; imageUrl?: string; loading?: boolean; error?: string };
};

/** Files are fixed result snapshots; summaries and task history belong in task details. */
export function ArtifactFilesView({
  result,
  loading,
  error,
  onRetry,
  onLoadMore,
  loadingMore,
  loadMoreFailed,
  fileUrl,
  onSelect,
  onDownload,
  downloadPending,
  downloadError,
  selectedPath,
  preview,
}: ArtifactFilesViewProps) {
  const t = useUiText();
  const file = result?.files.find((item) => item.path === selectedPath);
  const multiple = (result?.files.length ?? 0) > 1;
  return (
    <section className="completed-result" aria-label={t("Files")}>
      {loading ? (
        <EmptyState>{t("Loading result…")}</EmptyState>
      ) : error ? (
        <div className="artifact-files-notice" role="alert">
          <p>{error}</p>
          <button className="desktop-text-button" type="button" onClick={onRetry}>
            {t("Try again")}
          </button>
        </div>
      ) : !result ? (
        <EmptyState>{t("No artifact")}</EmptyState>
      ) : !result.snapshot_available ? (
        <EmptyState>
          {t(
            "The saved result is unavailable. Its files may have been removed from this computer.",
          )}
        </EmptyState>
      ) : result.files.length === 0 ? (
        <EmptyState>{t("This result has no downloadable files.")}</EmptyState>
      ) : (
        <div className={`artifact-files-layout${multiple ? " has-file-list" : ""}`}>
          {multiple ? (
            <nav className="completed-result-files" aria-label={t("Files")}>
              {result.files.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  className="completed-result-file-name"
                  aria-pressed={selectedPath === item.path}
                  onClick={() => onSelect(item.path)}
                >
                  <FileText aria-hidden="true" />
                  <span title={item.path}>
                    {item.name}
                    {result.files.some(
                      (other) => other.path !== item.path && other.name === item.name,
                    ) ? (
                      <small>{item.path}</small>
                    ) : null}
                  </span>
                </button>
              ))}
              {onLoadMore ? (
                <button
                  type="button"
                  className="desktop-text-button"
                  onClick={onLoadMore}
                  disabled={loadingMore}
                >
                  {loadingMore ? t("Loading…") : loadMoreFailed ? t("Try again") : t("Load more")}
                </button>
              ) : null}
            </nav>
          ) : null}
          {file ? (
            <section className="completed-result-preview" aria-label={file.name}>
              <header>
                <span className="artifact-file-title" title={file.path}>
                  <FileText aria-hidden="true" />
                  {file.name}
                </span>
                <span className="completed-result-size">
                  {file.size_bytes < 1024
                    ? `${file.size_bytes} B`
                    : file.size_bytes < 1024 * 1024
                      ? `${Math.ceil(file.size_bytes / 1024)} KB`
                      : `${(file.size_bytes / 1024 / 1024).toFixed(1)} MB`}
                </span>
                {file.downloadable && onDownload ? (
                  <button
                    className="desktop-icon-button"
                    type="button"
                    onClick={() => onDownload(file.path)}
                    disabled={downloadPending}
                    aria-busy={downloadPending}
                    aria-label={
                      downloadPending
                        ? t("Preparing download…")
                        : t("Download {0}", { "0": file.name })
                    }
                    title={t("Download")}
                  >
                    {downloadPending ? (
                      <LoaderCircle className="is-spinning" aria-hidden="true" />
                    ) : (
                      <Download aria-hidden="true" />
                    )}
                  </button>
                ) : file.downloadable ? (
                  <a
                    className="desktop-icon-button"
                    href={fileUrl(file.path)}
                    download={file.name}
                    aria-label={t("Download {0}", { "0": file.name })}
                    title={t("Download")}
                  >
                    <Download aria-hidden="true" />
                  </a>
                ) : (
                  <span className="completed-result-size">
                    {t(result.download_delivery === "r2" ? "Over 1 GB" : "Over 16 MB")}
                  </span>
                )}
              </header>
              {downloadError ? <p role="alert">{downloadError}</p> : null}
              <div className="artifact-file-content">
                {preview?.loading ? (
                  <p role="status">{t("Loading preview…")}</p>
                ) : preview?.error ? (
                  <p role="alert">{preview.error}</p>
                ) : file.preview === "none" ? (
                  <EmptyState>{t("Download this file to open it.")}</EmptyState>
                ) : preview?.imageUrl ? (
                  <img src={preview.imageUrl} alt={file.name} />
                ) : preview?.text !== undefined ? (
                  file.preview === "markdown" ? (
                    <MarkdownMessageContent document>{preview.text}</MarkdownMessageContent>
                  ) : (
                    <pre>{preview.text}</pre>
                  )
                ) : null}
              </div>
            </section>
          ) : (
            <EmptyState>{t("This file is not available in the saved result.")}</EmptyState>
          )}
        </div>
      )}
    </section>
  );
}

/** A secondary attachment action, never a pair of competing artifact tabs. */
export function ArtifactFilesAction({
  showFiles,
  onChange,
}: {
  showFiles: boolean;
  onChange: (show: boolean) => void;
}) {
  const t = useUiText();
  return (
    <button
      className="artifact-files-action"
      type="button"
      aria-label={showFiles ? t("Webpage") : t("Files")}
      onClick={() => onChange(!showFiles)}
    >
      {showFiles ? <ArrowLeft aria-hidden="true" /> : <Files aria-hidden="true" />}
      <span>{showFiles ? t("Webpage") : t("Files")}</span>
    </button>
  );
}
