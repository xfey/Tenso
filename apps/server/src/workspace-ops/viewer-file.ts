import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";

import sharp from "sharp";

import {
  DEFAULT_VIEWER_MAX_BYTES,
  MAX_VIEWER_MAX_BYTES,
  REFERENCE_IMAGE_ASSET_CACHE_VERSION,
  REFERENCE_IMAGE_PREVIEW_MAX_EDGE_PX,
  REFERENCE_IMAGE_THUMBNAIL_MAX_EDGE_PX,
  VIEWER_ASSET_READ_LIMIT_BYTES,
  VIEWER_HARD_READ_LIMIT_BYTES,
} from "./constants.js";
import { WorkspaceOpsError } from "./errors.js";
import {
  detectReferenceImageMediaType,
  referenceFileCategoryForPath,
} from "./reference-metadata.js";
import type {
  ReadViewerAssetOptions,
  ReadViewerFileOptions,
  ViewerAssetResult,
  ViewerAssetVariant,
  ViewerFileResult,
} from "./types.js";
import { readBlob, readViewerSnapshot, requireFileEntry } from "./viewer-git.js";
import { requireNormalizedViewerPath } from "./viewer-paths.js";
import { createViewerTreeEntry } from "./viewer-tree.js";

function hasBinaryMarker(buffer: Buffer): boolean {
  return buffer.includes(0);
}

function decodeUtf8(buffer: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
}

function decodeUtf8Prefix(buffer: Buffer, maxBytes: number): { text: string; bytes: number } {
  let bytes = Math.min(buffer.byteLength, maxBytes);
  for (let attempts = 0; attempts < 4 && bytes >= 0; attempts += 1) {
    const text = decodeUtf8(buffer.subarray(0, bytes));
    if (text !== null) {
      if (bytes === 0 && buffer.length > 0)
        throw new WorkspaceOpsError(
          "bad_request",
          "max_bytes must fit at least one UTF-8 character",
        );
      return { text, bytes };
    }
    bytes -= 1;
  }

  throw new WorkspaceOpsError("git_failed", "Could not split UTF-8 text at a valid boundary");
}

function countLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }

  return text.split("\n").length;
}

function normalizeMaxBytes(maxBytes: number | undefined): number {
  const normalized = maxBytes ?? DEFAULT_VIEWER_MAX_BYTES;
  if (!Number.isInteger(normalized) || normalized < 1 || normalized > MAX_VIEWER_MAX_BYTES) {
    throw new WorkspaceOpsError(
      "bad_request",
      `Viewer max_bytes must be an integer from 1 to ${MAX_VIEWER_MAX_BYTES}`,
    );
  }

  return normalized;
}

function referenceImageCachePath(options: {
  assetCacheRoot: string;
  blobOid: string;
  variant: Exclude<ViewerAssetVariant, "original">;
}): string {
  const blobOid = options.blobOid.toLowerCase();
  if (!/^[a-f0-9]{4,128}$/u.test(blobOid)) {
    throw new WorkspaceOpsError("validation_failed", "Viewer asset blob OID is invalid");
  }

  return join(
    options.assetCacheRoot,
    REFERENCE_IMAGE_ASSET_CACHE_VERSION,
    blobOid,
    `${options.variant}.webp`,
  );
}

function referenceImageVariantMaxEdge(variant: Exclude<ViewerAssetVariant, "original">): number {
  return variant === "thumbnail"
    ? REFERENCE_IMAGE_THUMBNAIL_MAX_EDGE_PX
    : REFERENCE_IMAGE_PREVIEW_MAX_EDGE_PX;
}

async function readOrCreateDerivedReferenceImage(options: {
  source: Buffer;
  assetCacheRoot: string;
  blobOid: string;
  variant: Exclude<ViewerAssetVariant, "original">;
}): Promise<Buffer> {
  const cachePath = referenceImageCachePath({
    assetCacheRoot: options.assetCacheRoot,
    blobOid: options.blobOid,
    variant: options.variant,
  });
  if (existsSync(cachePath)) {
    return readFileSync(cachePath);
  }

  let derived: Buffer;
  try {
    derived = await sharp(options.source, {
      animated: false,
      failOn: "error",
    })
      .rotate()
      .resize({
        width: referenceImageVariantMaxEdge(options.variant),
        height: referenceImageVariantMaxEdge(options.variant),
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({
        quality: options.variant === "thumbnail" ? 82 : 86,
      })
      .toBuffer();
  } catch {
    throw new WorkspaceOpsError("validation_failed", "Viewer asset could not be transformed");
  }

  mkdirSync(dirname(cachePath), { recursive: true, mode: 0o700 });
  writeFileSync(cachePath, derived);
  return derived;
}

export function readViewerFile(options: ReadViewerFileOptions): ViewerFileResult {
  const path = requireNormalizedViewerPath(options.path);
  if (path === "") {
    throw new WorkspaceOpsError("bad_request", "Viewer file path is required");
  }

  const maxBytes = normalizeMaxBytes(options.maxBytes);
  const snapshot = readViewerSnapshot(options);
  const entry = requireFileEntry({ workspaceRoot: options.workspaceRoot, path });
  const file = createViewerTreeEntry(entry, {
    path,
    parentPath: posix.dirname(path) === "." ? "" : posix.dirname(path),
    depth: 0,
  }) as ViewerFileResult["file"];

  if (entry.size > VIEWER_HARD_READ_LIMIT_BYTES) {
    return {
      snapshot,
      file,
      content: {
        kind: "omitted",
        reason: "too_large",
        total_bytes: entry.size,
      },
    };
  }

  if (options.expectedBlobOid !== undefined && options.expectedBlobOid !== entry.oid)
    throw new WorkspaceOpsError(
      "validation_failed",
      "The file changed; read it again from the start",
    );
  const offset = options.offsetBytes ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > entry.size)
    throw new WorkspaceOpsError("bad_request", "Invalid file offset");
  const blob = readBlob(options.workspaceRoot, entry.oid, entry.size);
  if (offset > 0 && offset < blob.length && (blob[offset]! & 0xc0) === 0x80)
    throw new WorkspaceOpsError("bad_request", "File offset must be a UTF-8 boundary");
  if (hasBinaryMarker(blob)) {
    return {
      snapshot,
      file,
      content: {
        kind: "omitted",
        reason: "binary",
        total_bytes: entry.size,
      },
    };
  }

  const fullText = decodeUtf8(blob);
  if (fullText === null) {
    return {
      snapshot,
      file,
      content: {
        kind: "omitted",
        reason: "unsupported_encoding",
        total_bytes: entry.size,
      },
    };
  }

  const truncated = entry.size - offset > maxBytes;
  const prefix = decodeUtf8Prefix(blob.subarray(offset), maxBytes);

  return {
    snapshot,
    file,
    content: {
      kind: "text",
      encoding: "utf-8",
      text: prefix.text,
      truncated,
      bytes_returned: prefix.bytes,
      total_bytes: entry.size,
      line_count: countLines(prefix.text),
    },
  };
}

export async function readViewerAsset(options: ReadViewerAssetOptions): Promise<ViewerAssetResult> {
  const path = requireNormalizedViewerPath(options.path);
  if (path === "") {
    throw new WorkspaceOpsError("bad_request", "Viewer asset path is required");
  }

  const category = referenceFileCategoryForPath(path);
  if (category !== "image") {
    throw new WorkspaceOpsError("forbidden", "Viewer asset path is not a reference image");
  }

  const snapshot = readViewerSnapshot(options);
  const entry = requireFileEntry({ workspaceRoot: options.workspaceRoot, path });
  if (entry.oid !== options.version) {
    throw new WorkspaceOpsError("not_found", "Viewer asset version was not found");
  }
  if (entry.size > VIEWER_ASSET_READ_LIMIT_BYTES) {
    throw new WorkspaceOpsError("validation_failed", "Viewer asset is too large");
  }

  const file = createViewerTreeEntry(entry, {
    path,
    parentPath: posix.dirname(path) === "." ? "" : posix.dirname(path),
    depth: 0,
  }) as ViewerAssetResult["file"];
  const content = readBlob(options.workspaceRoot, entry.oid, entry.size);
  const mediaType = detectReferenceImageMediaType(content);
  if (mediaType === undefined) {
    throw new WorkspaceOpsError("validation_failed", "Viewer asset is not a supported image");
  }

  if (options.variant !== "original") {
    return {
      snapshot,
      file,
      variant: options.variant,
      cache_version: REFERENCE_IMAGE_ASSET_CACHE_VERSION,
      media_type: "image/webp",
      content: await readOrCreateDerivedReferenceImage({
        source: content,
        assetCacheRoot: options.assetCacheRoot,
        blobOid: file.blob_oid,
        variant: options.variant,
      }),
    };
  }

  return {
    snapshot,
    file,
    variant: options.variant,
    media_type: mediaType,
    content,
  };
}
