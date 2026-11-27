import { useUiText } from "../failure-notice.js";
import { useState, type ComponentPropsWithoutRef, type DragEvent, type ReactNode } from "react";
import { UploadCloud } from "lucide-react";

import { cn } from "../../utils/index.js";

export type FileDropUploadZoneProps = ComponentPropsWithoutRef<"section"> & {
  children: ReactNode;
  dropLabel?: string;
  pending?: boolean;
  disabled?: boolean;
  onFilesUpload?: ((files: globalThis.File[]) => void) | undefined;
};

function dragEventHasFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes("Files");
}

function filesFromDrop(event: DragEvent<HTMLElement>): globalThis.File[] {
  return Array.from(event.dataTransfer.files);
}

export function FileDropUploadZone({
  children,
  dropLabel,
  pending = false,
  disabled = false,
  onFilesUpload,
  className,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
  ...props
}: FileDropUploadZoneProps) {
  const t = useUiText();
  dropLabel ??= t("Drop files to upload");
  const [dragDepth, setDragDepth] = useState(0);
  const unavailable = disabled || pending || onFilesUpload === undefined;
  const dropActive = dragDepth > 0 && !unavailable;

  const handleDragEnter = (event: DragEvent<HTMLElement>) => {
    onDragEnter?.(event);
    if (event.defaultPrevented || !dragEventHasFiles(event)) {
      return;
    }

    event.preventDefault();
    setDragDepth((depth) => depth + 1);
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    onDragOver?.(event);
    if (event.defaultPrevented || !dragEventHasFiles(event)) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = unavailable ? "none" : "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    onDragLeave?.(event);
    if (event.defaultPrevented || !dragEventHasFiles(event)) {
      return;
    }

    event.preventDefault();
    setDragDepth((depth) => Math.max(0, depth - 1));
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    onDrop?.(event);
    if (event.defaultPrevented || !dragEventHasFiles(event)) {
      return;
    }

    event.preventDefault();
    setDragDepth(0);
    if (unavailable) {
      return;
    }

    const files = filesFromDrop(event);
    if (files.length > 0) {
      onFilesUpload?.(files);
    }
  };

  return (
    <section
      className={cn(
        "file-drop-upload-zone",
        dropActive ? "is-file-drop-active" : undefined,
        className,
      )}
      aria-busy={pending}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      {...props}
    >
      {children}
      {onFilesUpload === undefined ? null : (
        <div className="file-drop-overlay" aria-hidden={!dropActive}>
          <span>
            <UploadCloud aria-hidden="true" />
            {dropLabel}
          </span>
        </div>
      )}
    </section>
  );
}
