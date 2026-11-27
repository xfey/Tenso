import { useUiText } from "../failure-notice.js";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import {
  Clock3,
  File as FileIcon,
  FileCheck,
  FileLock2,
  FileText,
  Folder,
  Image as ImageIcon,
  Tags,
} from "lucide-react";

import { cn } from "../../utils/index.js";
import { IconTile } from "../panel.js";
import { FileDropUploadZone } from "./file-drop-upload-zone.js";
import { MarkdownMessageContent } from "./messages.js";
import { FileUploadAction } from "./file-upload-action.js";

export type ReferenceFileRow = {
  path: string;
  name: string;
  meta: string;
  folderGroup?: string;
  category?: "file" | "image";
  thumbnailUrl?: string;
  selected?: boolean;
  canPreview?: boolean;
  extension?: string;
};

export type ReferenceDetail = {
  title: string;
  meta?: string;
  summary?: string;
  summaryStatus?: string;
  content?: string;
  markdown?: boolean;
  imageUrl?: string;
  unavailableReason?: string;
};

export type ReferenceFileSortMode = "time" | "type";

export type ReferencesPanelProps = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  title?: string;
  description?: string;
  files: ReferenceFileRow[];
  detail?: ReferenceDetail;
  presentation?: "panel" | "content";
  uploadPending?: boolean;
  fileSortMode?: ReferenceFileSortMode;
  empty?: ReactNode;
  onSelectFile?: (path: string) => void;
  onUploadFile?: (file: globalThis.File) => void;
  onDropFiles?: (files: globalThis.File[]) => void;
  onFileSortModeChange?: (mode: ReferenceFileSortMode) => void;
};

function ReferenceRowIcon({ row }: { row: ReferenceFileRow }) {
  if (row.category === "image") {
    return <ImageIcon aria-hidden="true" />;
  }
  if (row.canPreview === false) {
    return <FileLock2 aria-hidden="true" />;
  }
  if (row.selected === true) {
    return <FileCheck aria-hidden="true" />;
  }
  if (row.extension === "md" || row.extension === "txt") {
    return <FileText aria-hidden="true" />;
  }

  return <FileIcon aria-hidden="true" />;
}

function ReferenceFileButton({
  row,
  onSelectFile,
}: {
  row: ReferenceFileRow;
  onSelectFile?: (path: string) => void;
}) {
  return (
    <button
      className={cn("reference-row", row.selected === true ? "is-selected" : undefined)}
      type="button"
      aria-current={row.selected === true ? "true" : undefined}
      onClick={() => onSelectFile?.(row.path)}
    >
      <span className="reference-file-icon" aria-hidden="true">
        <ReferenceRowIcon row={row} />
      </span>
      <span className="reference-row-main">
        <strong>{row.name}</strong>
        <span>{row.meta}</span>
      </span>
    </button>
  );
}

function ReferenceFolderGroup({
  name,
  rows,
  onSelectFile,
}: {
  name: string;
  rows: ReferenceFileRow[];
  onSelectFile?: (path: string) => void;
}) {
  const t = useUiText();
  return (
    <details className="reference-folder-group">
      <summary className="reference-folder-head">
        <span className="reference-file-icon" aria-hidden="true">
          <Folder />
        </span>
        <span className="reference-row-main">
          <strong>{name}</strong>
          <span>
            {t(rows.length === 1 ? "{0} file" : "{0} files", {
              "0": rows.length.toLocaleString(t.locale),
            })}
          </span>
        </span>
      </summary>
      <div className="reference-folder-files">
        {rows.map((row) => (
          <ReferenceFileButton
            row={row}
            key={row.path}
            {...(onSelectFile === undefined ? {} : { onSelectFile })}
          />
        ))}
      </div>
    </details>
  );
}

function groupedFolderFiles(rows: ReferenceFileRow[]): Array<{
  name: string;
  rows: ReferenceFileRow[];
}> {
  const groups = new Map<string, ReferenceFileRow[]>();
  for (const row of rows) {
    if (row.folderGroup === undefined) {
      continue;
    }
    const groupRows = groups.get(row.folderGroup) ?? [];
    groupRows.push(row);
    groups.set(row.folderGroup, groupRows);
  }

  return [...groups.entries()].map(([name, groupRows]) => ({ name, rows: groupRows }));
}

export function ReferencesPanel({
  title,
  description,
  files,
  detail,
  presentation = "panel",
  uploadPending = false,
  fileSortMode = "time",
  empty,
  onSelectFile,
  onUploadFile,
  onDropFiles,
  onFileSortModeChange,
  className,
  ...props
}: ReferencesPanelProps) {
  const t = useUiText();
  title ??= t("References");

  const imageFiles = files.filter((file) => file.category === "image");
  const regularFiles = files.filter((file) => file.category !== "image");
  const directFiles = regularFiles.filter((file) => file.folderGroup === undefined);
  const folderGroups = groupedFolderFiles(regularFiles);
  const renderImageTiles = (rows: ReferenceFileRow[]) => (
    <div
      className="reference-image-strip"
      role="list"
      aria-label={t("Reference images")}
      onWheel={(event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
          event.currentTarget.scrollLeft += event.deltaY;
          event.preventDefault();
        }
      }}
    >
      {rows.map((file) => (
        <button
          className={cn("reference-image-tile", file.selected === true ? "is-selected" : undefined)}
          type="button"
          aria-current={file.selected === true ? "true" : undefined}
          aria-label={t("Open {0}", { "0": file.name })}
          key={file.path}
          onClick={() => onSelectFile?.(file.path)}
        >
          {file.thumbnailUrl === undefined ? (
            <span className="reference-image-tile-fallback" aria-hidden="true">
              <ImageIcon />
            </span>
          ) : (
            <img src={file.thumbnailUrl} alt={file.name} loading="lazy" decoding="async" />
          )}
          <span>{file.name}</span>
        </button>
      ))}
    </div>
  );
  const renderFileRows = (rows: ReferenceFileRow[]) =>
    rows.map((file) => (
      <ReferenceFileButton
        row={file}
        key={file.path}
        {...(onSelectFile === undefined ? {} : { onSelectFile })}
      />
    ));

  const handleDropFiles =
    onDropFiles ??
    (onUploadFile === undefined
      ? undefined
      : (droppedFiles: globalThis.File[]) => {
          for (const file of droppedFiles) {
            onUploadFile(file);
          }
        });

  return (
    <FileDropUploadZone
      className={cn(
        "panel references-panel",
        presentation === "content" && "is-frameless",
        description === undefined ? undefined : "has-description",
        className,
      )}
      aria-label={title}
      dropLabel={t("Drop reference files to upload")}
      pending={uploadPending}
      onFilesUpload={handleDropFiles}
      {...props}
    >
      {presentation === "content" ? null : (
        <div className="panel-header">
          <div className="panel-title">
            <IconTile icon={<FileText aria-hidden="true" />} />
            <h3>{title}</h3>
          </div>
          {onUploadFile === undefined ? null : (
            <div className="panel-actions">
              <FileUploadAction
                variant="action"
                className="reference-upload-button"
                label={t("Upload")}
                pendingLabel={t("Uploading")}
                pending={uploadPending}
                onFileUpload={onUploadFile}
              />
            </div>
          )}
        </div>
      )}

      {description === undefined ? null : (
        <p className="reference-panel-description">{description}</p>
      )}
      <div className="reference-board-body">
        {files.length === 0 ? (
          <div className="reference-board-empty">
            {empty ?? <div className="reference-empty">{t("No reference files")}</div>}
          </div>
        ) : (
          <>
            <div className="reference-list" aria-label={t("Reference file list")}>
              {imageFiles.length === 0 ? null : (
                <>
                  <div className="reference-section-label">{t("Images")}</div>
                  {renderImageTiles(imageFiles)}
                </>
              )}
              {regularFiles.length === 0 ? null : (
                <>
                  <div className="reference-files-head">
                    <div className="reference-section-label">{t("Files")}</div>
                    {onFileSortModeChange === undefined ? null : (
                      <div
                        className="reference-list-toolbar"
                        role="toolbar"
                        aria-label={t("Sort files")}
                      >
                        <button
                          className={cn(
                            "reference-sort-button",
                            fileSortMode === "time" ? "is-active" : undefined,
                          )}
                          type="button"
                          aria-label={t("Sort files by upload time")}
                          aria-pressed={fileSortMode === "time"}
                          onClick={() => onFileSortModeChange("time")}
                        >
                          <Clock3 aria-hidden="true" />
                        </button>
                        <button
                          className={cn(
                            "reference-sort-button",
                            fileSortMode === "type" ? "is-active" : undefined,
                          )}
                          type="button"
                          aria-label={t("Sort files by type")}
                          aria-pressed={fileSortMode === "type"}
                          onClick={() => onFileSortModeChange("type")}
                        >
                          <Tags aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                  {renderFileRows(directFiles)}
                  {folderGroups.map((group) => (
                    <ReferenceFolderGroup
                      name={group.name}
                      rows={group.rows}
                      key={group.name}
                      {...(onSelectFile === undefined ? {} : { onSelectFile })}
                    />
                  ))}
                </>
              )}
            </div>

            <aside className="reference-detail-card" aria-label={t("Selected reference content")}>
              <div className="reference-detail-head">
                <h4>{detail?.title ?? t("No file selected")}</h4>
                {detail?.meta === undefined ? null : <p>{detail.meta}</p>}
              </div>
              <div className="reference-detail-section">
                <span className="task-section-label">{t("Summary")}</span>
                <p className="reference-summary">
                  {detail?.summary ?? detail?.summaryStatus ?? t("Summary not available yet")}
                </p>
                {detail?.summary === undefined || detail.summaryStatus === undefined ? null : (
                  <p className="reference-summary-status">{detail.summaryStatus}</p>
                )}
              </div>
              <div className="reference-detail-section">
                <span className="task-section-label">{t("Content")}</span>
                {detail?.content !== undefined ? (
                  detail.markdown ? (
                    <MarkdownMessageContent document className="reference-markdown">
                      {detail.content}
                    </MarkdownMessageContent>
                  ) : (
                    <pre className="reference-content">
                      <code>{detail.content}</code>
                    </pre>
                  )
                ) : detail?.imageUrl !== undefined ? (
                  <img
                    className="reference-image-preview"
                    src={detail.imageUrl}
                    alt={detail.title}
                    decoding="async"
                  />
                ) : (
                  <p className="reference-content">
                    {detail?.unavailableReason ?? t("Select a reference file")}
                  </p>
                )}
              </div>
            </aside>
          </>
        )}
      </div>
    </FileDropUploadZone>
  );
}
