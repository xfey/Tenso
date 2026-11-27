import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ReferenceFileProjection } from "@tutti/api-client";
import type { ReferenceFileRow } from "@tutti/ui";

import { blockedReasonLabel, formatBytes } from "./shared.js";

export function referenceSummaryDetail(
  file: ReferenceFileProjection,
  t: UiTranslator = englishText,
): {
  summary?: string;
  summaryStatus?: string;
} {
  const summary = file.summary;
  if (summary === undefined || summary.status === "missing") {
    return { summaryStatus: t("Summary not available yet") };
  }
  if (summary.status === "stale") {
    return {
      ...(summary.text === undefined ? {} : { summary: summary.text }),
      summaryStatus: t("Summary may be out of date"),
    };
  }
  if (summary.status === "unavailable") {
    return {
      ...(summary.text === undefined ? {} : { summary: summary.text }),
      summaryStatus: t("Summary could not be generated"),
    };
  }

  return summary.text === undefined
    ? { summaryStatus: t("Summary unavailable") }
    : { summary: summary.text };
}

export function referenceFileRowMeta(
  file: ReferenceFileProjection,
  t: UiTranslator = englishText,
): string {
  if (file.category === "image") {
    return [file.media_type ?? t("Image"), formatBytes(file.size_bytes)].join(" · ");
  }

  const parts = [formatBytes(file.size_bytes)];
  if (!file.text_read.can_read) {
    parts.push(blockedReasonLabel(file.text_read.blocked_reason, t));
  }

  return parts.join(" · ");
}

export function referenceFolderGroup(file: ReferenceFileProjection): string | undefined {
  const prefix = "docs/reference/";
  if (!file.path.startsWith(prefix)) {
    return undefined;
  }
  const [first, second] = file.path.slice(prefix.length).split("/");
  if (
    first === undefined ||
    first.length === 0 ||
    second === undefined ||
    first === "files" ||
    first === "images"
  ) {
    return undefined;
  }

  return first;
}

export function referenceRowName(
  file: ReferenceFileProjection,
  folderGroup = referenceFolderGroup(file),
): string {
  if (folderGroup === undefined) {
    const uploadPrefix =
      file.category === "image" ? "docs/reference/images/" : "docs/reference/files/";
    return file.path.startsWith(uploadPrefix) ? file.path.slice(uploadPrefix.length) : file.name;
  }

  return file.path.slice(`docs/reference/${folderGroup}/`.length);
}

export function mapReferenceFileRow(
  file: ReferenceFileProjection,
  options: { selected: boolean; thumbnailUrl?: string },
  t: UiTranslator = englishText,
): ReferenceFileRow {
  const folderGroup = referenceFolderGroup(file);
  return {
    path: file.path,
    name: referenceRowName(file, folderGroup),
    meta: referenceFileRowMeta(file, t),
    ...(folderGroup === undefined ? {} : { folderGroup }),
    selected: options.selected,
    canPreview: file.text_read.can_read,
    category: file.category,
    ...(options.thumbnailUrl === undefined ? {} : { thumbnailUrl: options.thumbnailUrl }),
    ...(file.extension === undefined ? {} : { extension: file.extension }),
  };
}
