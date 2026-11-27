import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { ArtifactManifest, ArtifactProjection } from "@tutti/shared/schemas/api";

import {
  ARTIFACT_MANIFEST_PATH,
  MAX_ARTIFACT_MANIFEST_BYTES,
  parseArtifactManifestContract,
  type ValidatedArtifactRuntime,
} from "./manifest-contract.js";

type ArtifactInvalidProjection = Extract<ArtifactProjection, { status: "invalid" }>;

export type LiveArtifactDeclaration =
  | {
      status: "not_declared";
      projection: Extract<ArtifactProjection, { status: "not_declared" }>;
    }
  | {
      status: "invalid";
      projection: ArtifactInvalidProjection;
    }
  | {
      status: "declared";
      manifest: ArtifactManifest;
      runtime: ValidatedArtifactRuntime;
    };

function truncateMessage(message: string): string {
  const normalized = message.replace(/\s+/gu, " ").trim();
  return normalized.length <= 220 ? normalized : `${normalized.slice(0, 217)}...`;
}

function invalidArtifact(code: string, message: string): LiveArtifactDeclaration {
  return {
    status: "invalid",
    projection: {
      status: "invalid",
      error: {
        code,
        message: truncateMessage(message),
      },
    },
  };
}

function isContainedPath(root: string, target: string): boolean {
  const relativePath = relative(root, target);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function requireContainedPath(options: {
  workspaceRealPath: string;
  repoPath: string;
  kind: "file" | "directory";
  label: string;
}): LiveArtifactDeclaration | null {
  try {
    const target = realpathSync.native(resolve(options.workspaceRealPath, options.repoPath));
    const stat = lstatSync(target);
    const expectedKind = options.kind === "file" ? stat.isFile() : stat.isDirectory();
    if (!isContainedPath(options.workspaceRealPath, target) || !expectedKind) {
      return invalidArtifact("invalid_path", `${options.label} is not a contained ${options.kind}`);
    }
    return null;
  } catch {
    return invalidArtifact("not_found", `${options.label} does not exist`);
  }
}

export function readLiveArtifactDeclaration(options: {
  workspaceRoot: string;
}): LiveArtifactDeclaration {
  let workspaceRealPath: string;
  try {
    workspaceRealPath = realpathSync.native(options.workspaceRoot);
  } catch {
    return invalidArtifact("workspace_unavailable", "Project workspace is unavailable");
  }

  const manifestPath = join(workspaceRealPath, ARTIFACT_MANIFEST_PATH);
  let manifestStat;
  try {
    manifestStat = lstatSync(manifestPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        status: "not_declared",
        projection: { status: "not_declared" },
      };
    }
    return invalidArtifact("manifest_unavailable", "Artifact manifest cannot be read");
  }
  if (!manifestStat.isFile()) {
    return invalidArtifact("invalid_manifest", "Artifact manifest path is not a regular file");
  }
  if (manifestStat.size > MAX_ARTIFACT_MANIFEST_BYTES) {
    return invalidArtifact("too_large", "Artifact manifest is too large");
  }

  let manifestContent: Buffer;
  try {
    manifestContent = readFileSync(manifestPath);
  } catch {
    return invalidArtifact("manifest_unavailable", "Artifact manifest cannot be read");
  }
  const parsed = parseArtifactManifestContract(manifestContent);
  if (!parsed.ok) {
    return invalidArtifact(parsed.error.code, parsed.error.message);
  }

  const runtime = parsed.declaration.runtime;
  if (runtime.kind === "static") {
    const rootError = requireContainedPath({
      workspaceRealPath,
      repoPath: runtime.root_path,
      kind: "directory",
      label: "Static artifact root",
    });
    if (rootError !== null) {
      return rootError;
    }
    const entryError = requireContainedPath({
      workspaceRealPath,
      repoPath: runtime.entry_repo_path,
      kind: "file",
      label: "Static artifact entry",
    });
    if (entryError !== null) {
      return entryError;
    }
  } else {
    const cwdError = requireContainedPath({
      workspaceRealPath,
      repoPath: runtime.cwd_path,
      kind: "directory",
      label: "Server artifact cwd",
    });
    if (cwdError !== null) {
      return cwdError;
    }
  }

  return {
    status: "declared",
    manifest: parsed.declaration.manifest,
    runtime,
  };
}
