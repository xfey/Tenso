import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, posix, relative, resolve } from "node:path";

import { VIEWER_HARD_READ_LIMIT_BYTES } from "../workspace-ops/constants.js";
import { WorkspaceOpsError } from "../workspace-ops/errors.js";
import { requireNormalizedViewerPath } from "../workspace-ops/viewer-paths.js";

import {
  readLiveArtifactDeclaration,
  type LiveArtifactDeclaration,
} from "./live-manifest.js";

export const ARTIFACT_PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'self' https: 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'self' https: 'unsafe-inline'",
  "img-src 'self' https: data: blob:",
  "font-src 'self' https: data:",
  "media-src 'self' https: data: blob:",
  "connect-src https: wss:",
  "worker-src 'self' blob:",
  "frame-src https:",
  "frame-ancestors 'self'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

export type ArtifactStaticPreviewFile = {
  media_type: string;
  content: Buffer;
};

export type ReadArtifactStaticPreviewOptions = {
  workspaceRoot: string;
  path: string | undefined;
  declaration?: LiveArtifactDeclaration;
};

const MEDIA_TYPE_BY_EXTENSION = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".htm", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
  [".wasm", "application/wasm"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
]);

const FORBIDDEN_EXTENSIONS = new Set([
  ".map",
  ".log",
  ".sqlite",
  ".sqlite3",
  ".db",
  ".bak",
]);

function decodePath(path: string | undefined): string {
  if (path === undefined || path === "") {
    return "";
  }

  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function hasHiddenSegment(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

function extensionFor(path: string): string {
  const extension = posix.extname(path).toLowerCase();
  return extension;
}

function mediaTypeFor(path: string): string {
  const mediaType = MEDIA_TYPE_BY_EXTENSION.get(extensionFor(path));
  if (mediaType === undefined) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Artifact preview file type is not supported",
    );
  }

  return mediaType;
}

function previewResourceDirectory(resourcePath: string | undefined): string {
  const normalized = (resourcePath ?? "").split("?")[0]?.replace(/^\/+/u, "") ?? "";
  if (normalized === "" || normalized.endsWith("/")) {
    return normalized.replace(/\/+$/u, "");
  }

  const directory = posix.dirname(normalized);
  return directory === "." ? "" : directory;
}

function rewriteRootRelativePreviewPath(
  pathWithoutLeadingSlash: string,
  resourcePath: string | undefined,
): string {
  const targetPath = pathWithoutLeadingSlash.replace(/^\/+/u, "");
  const relativePath = posix.relative(previewResourceDirectory(resourcePath), targetPath);
  return relativePath === "" ? "." : relativePath;
}

function rewriteHtmlRootRelativeUrls(content: string, resourcePath: string | undefined): string {
  return content.replace(
    /\b(href|src|poster|data|action)\s*=\s*(["'])\/(?!\/)([^"']*)\2/giu,
    (_match, attribute: string, quote: string, path: string) =>
      `${attribute}=${quote}${rewriteRootRelativePreviewPath(path, resourcePath)}${quote}`,
  );
}

function rewriteCssRootRelativeUrls(content: string, resourcePath: string | undefined): string {
  return content
    .replace(
      /url\(\s*(["']?)\/(?!\/)([^)"']+)\1\s*\)/giu,
      (_match, quote: string, path: string) =>
        `url(${quote}${rewriteRootRelativePreviewPath(path, resourcePath)}${quote})`,
    )
    .replace(
      /(@import\s+)(["'])\/(?!\/)([^"']+)\2/giu,
      (_match, prefix: string, quote: string, path: string) =>
        `${prefix}${quote}${rewriteRootRelativePreviewPath(path, resourcePath)}${quote}`,
    );
}

export function rewriteArtifactPreviewResourceUrls(options: {
  mediaType: string | undefined;
  content: Buffer;
  resourcePath?: string;
}): Buffer {
  const mediaType = options.mediaType?.toLowerCase() ?? "";
  if (mediaType.includes("text/html")) {
    return Buffer.from(
      rewriteHtmlRootRelativeUrls(options.content.toString("utf8"), options.resourcePath),
      "utf8",
    );
  }
  if (mediaType.includes("text/css")) {
    return Buffer.from(
      rewriteCssRootRelativeUrls(options.content.toString("utf8"), options.resourcePath),
      "utf8",
    );
  }

  return options.content;
}

function requireSafeArtifactAssetPath(path: string): string {
  let normalized: string;
  try {
    normalized = requireNormalizedViewerPath(path);
  } catch (error) {
    if (error instanceof WorkspaceOpsError) {
      throw new WorkspaceOpsError("forbidden", "Artifact preview path is not allowed");
    }

    throw error;
  }

  if (hasHiddenSegment(normalized)) {
    throw new WorkspaceOpsError("forbidden", "Artifact preview path is not allowed");
  }
  if (FORBIDDEN_EXTENSIONS.has(extensionFor(normalized))) {
    throw new WorkspaceOpsError("forbidden", "Artifact preview file type is not allowed");
  }

  return normalized;
}

function requireDeclaredStaticArtifact(
  declaration: LiveArtifactDeclaration,
): Extract<LiveArtifactDeclaration, { status: "declared" }> {
  if (declaration.status === "not_declared") {
    throw new WorkspaceOpsError("not_found", "Artifact is not declared");
  }
  if (declaration.status === "invalid") {
    throw new WorkspaceOpsError("validation_failed", "Artifact manifest is invalid");
  }
  if (declaration.runtime.kind !== "static") {
    throw new WorkspaceOpsError("validation_failed", "Artifact is not static");
  }

  return declaration;
}

export function readArtifactStaticPreview(
  options: ReadArtifactStaticPreviewOptions,
): ArtifactStaticPreviewFile {
  const declaration = requireDeclaredStaticArtifact(
    options.declaration ?? readLiveArtifactDeclaration({ workspaceRoot: options.workspaceRoot }),
  );
  const runtime = declaration.runtime;
  if (runtime.kind !== "static") {
    throw new WorkspaceOpsError("validation_failed", "Artifact is not static");
  }

  const requestedPath = requireSafeArtifactAssetPath(decodePath(options.path));
  const relativePath = requestedPath === "" ? runtime.entry_path : requestedPath;
  const repoPath =
    runtime.root_path === "" ? relativePath : posix.join(runtime.root_path, relativePath);
  let filePath: string;
  let entrySize: number;
  try {
    const workspaceRealPath = realpathSync.native(options.workspaceRoot);
    filePath = realpathSync.native(resolve(workspaceRealPath, repoPath));
    const relativePath = relative(workspaceRealPath, filePath);
    if (
      (relativePath !== "" && (relativePath.startsWith("..") || isAbsolute(relativePath))) ||
      !lstatSync(filePath).isFile()
    ) {
      throw new Error("Artifact preview path is not a contained file");
    }
    entrySize = lstatSync(filePath).size;
  } catch {
    throw new WorkspaceOpsError("not_found", "Artifact preview file was not found");
  }
  if (entrySize > VIEWER_HARD_READ_LIMIT_BYTES) {
    throw new WorkspaceOpsError("validation_failed", "Artifact preview file is too large");
  }

  const mediaType = mediaTypeFor(repoPath);

  return {
    media_type: mediaType,
    content: rewriteArtifactPreviewResourceUrls({
      mediaType,
      resourcePath: relativePath,
      content: readFileSync(filePath),
    }),
  };
}
