import { extname } from "node:path";

import {
  REFERENCE_DIRECTORY_PATH,
  REFERENCE_FILES_DIRECTORY_PATH,
  REFERENCE_IMAGES_DIRECTORY_PATH,
  REFERENCE_INDEX_PATH,
} from "./constants.js";
import type { ReferenceFileCategory, ViewerAssetResult } from "./types.js";

const REFERENCE_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const REFERENCE_IMAGE_MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function normalizeMediaType(mediaType: string | undefined): string | undefined {
  const normalized = mediaType?.split(";")[0]?.trim().toLowerCase();
  return normalized === undefined || normalized === "" ? undefined : normalized;
}

export function detectReferenceImageMediaType(
  content: Buffer,
): ViewerAssetResult["media_type"] | undefined {
  if (
    content.byteLength >= 8 &&
    content[0] === 0x89 &&
    content[1] === 0x50 &&
    content[2] === 0x4e &&
    content[3] === 0x47 &&
    content[4] === 0x0d &&
    content[5] === 0x0a &&
    content[6] === 0x1a &&
    content[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    content.byteLength >= 3 &&
    content[0] === 0xff &&
    content[1] === 0xd8 &&
    content[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    content.byteLength >= 6 &&
    (content.subarray(0, 6).toString("ascii") === "GIF87a" ||
      content.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    return "image/gif";
  }
  if (
    content.byteLength >= 12 &&
    content.subarray(0, 4).toString("ascii") === "RIFF" &&
    content.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }

  return undefined;
}

export function classifyReferenceUpload(options: {
  fileName: string;
  content: Buffer;
  mediaType?: string;
}): { category: ReferenceFileCategory; directoryPath: string } {
  const detectedImage = detectReferenceImageMediaType(options.content);
  if (detectedImage === undefined) {
    return { category: "file", directoryPath: REFERENCE_FILES_DIRECTORY_PATH };
  }

  const extension = extname(options.fileName).toLowerCase();
  const mediaType = normalizeMediaType(options.mediaType);
  if (
    REFERENCE_IMAGE_EXTENSIONS.has(extension) ||
    mediaType === undefined ||
    REFERENCE_IMAGE_MEDIA_TYPES.has(mediaType)
  ) {
    return { category: "image", directoryPath: REFERENCE_IMAGES_DIRECTORY_PATH };
  }

  return { category: "file", directoryPath: REFERENCE_FILES_DIRECTORY_PATH };
}

export function referenceFileCategoryForPath(path: string): ReferenceFileCategory | undefined {
  if (path.startsWith(`${REFERENCE_IMAGES_DIRECTORY_PATH}/`)) {
    return "image";
  }
  if (isReferenceFilePath(path)) {
    return "file";
  }

  return undefined;
}

export function isReferenceFilePath(path: string): boolean {
  return path !== REFERENCE_INDEX_PATH && path.startsWith(`${REFERENCE_DIRECTORY_PATH}/`);
}

export function referenceFolderGroupForPath(path: string): string | undefined {
  if (!isReferenceFilePath(path)) {
    return undefined;
  }
  const rest = path.slice(REFERENCE_DIRECTORY_PATH.length + 1);
  const [first, second] = rest.split("/");
  if (first === undefined || first.length === 0 || second === undefined) {
    return undefined;
  }

  return first;
}

export function referenceMediaTypeForPath(path: string): string | undefined {
  const extension = extname(path).toLowerCase();
  switch (extension) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".md":
    case ".markdown":
      return "text/markdown";
    case ".txt":
      return "text/plain";
    default:
      return undefined;
  }
}
