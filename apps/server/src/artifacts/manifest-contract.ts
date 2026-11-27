import { posix } from "node:path";

import { Value } from "@sinclair/typebox/value";
import type { ArtifactManifest } from "@tutti/shared/schemas/api";
import { ArtifactManifestSchema } from "@tutti/shared/schemas/api";
import { classifyViewerPath } from "@tutti/shared/utils";

export const ARTIFACT_MANIFEST_PATH = "tutti.artifact.json" as const;
export const MAX_ARTIFACT_MANIFEST_BYTES = 64 * 1024;

const HTML_ENTRY_PATTERN = /\.html?$/iu;
const STATIC_ARTIFACT_FIELDS = new Set(["title", "kind", "root", "entry", "network"]);
const SERVER_ARTIFACT_FIELDS = new Set(["title", "kind", "cwd", "entry", "network"]);

export type ArtifactContractError = {
  code:
    | "too_large"
    | "unsupported_encoding"
    | "invalid_json"
    | "invalid_schema"
    | "invalid_path"
    | "invalid_entry";
  message: string;
};

export type ValidatedArtifactRuntime =
  | {
      kind: "static";
      root_path: string;
      entry_path: string;
      entry_repo_path: string;
    }
  | {
      kind: "server";
      cwd_path: string;
      entry_path: string;
    };

export type ValidatedArtifactContract = {
  manifest: ArtifactManifest;
  runtime: ValidatedArtifactRuntime;
};

export type ArtifactContractResult =
  | { ok: true; declaration: ValidatedArtifactContract }
  | { ok: false; error: ArtifactContractError };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unexpectedArtifactField(
  artifact: Record<string, unknown>,
  allowedFields: ReadonlySet<string>,
): string | null {
  return Object.keys(artifact).find((field) => !allowedFields.has(field)) ?? null;
}

function artifactSchemaHint(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }

  const artifact = value.artifact;
  if (!isRecord(artifact)) {
    return null;
  }

  const title = artifact.title;
  if (typeof title !== "string" || title.trim().length === 0) {
    return "artifact.title is required";
  }
  if (title.length > 120) {
    return "artifact.title must be 120 characters or less";
  }

  if (artifact.kind === "static") {
    if (typeof artifact.root !== "string" || artifact.root.length === 0) {
      return "static artifact root is required";
    }
    if (typeof artifact.entry !== "string" || artifact.entry.length === 0) {
      return "static artifact entry is required";
    }
    if (artifact.network === undefined) {
      return "static artifact network is required";
    }
    if (typeof artifact.network !== "boolean") {
      return "static artifact network must be a boolean";
    }
    const unexpected = unexpectedArtifactField(artifact, STATIC_ARTIFACT_FIELDS);
    return unexpected === null ? null : `static artifact field "${unexpected}" is not allowed`;
  }

  if (artifact.kind === "server") {
    if (typeof artifact.cwd !== "string" || artifact.cwd.length === 0) {
      return "server artifact cwd is required";
    }
    if (typeof artifact.entry !== "string" || artifact.entry.length === 0) {
      return "server artifact entry is required";
    }
    if (!artifact.entry.startsWith("/")) {
      return "server artifact entry must start with /";
    }
    if (artifact.network === undefined) {
      return "server artifact network is required";
    }
    if (typeof artifact.network !== "boolean") {
      return "server artifact network must be a boolean";
    }
    const unexpected = unexpectedArtifactField(artifact, SERVER_ARTIFACT_FIELDS);
    return unexpected === null ? null : `server artifact field "${unexpected}" is not allowed`;
  }

  return 'artifact.kind must be "static" or "server"';
}

function firstSchemaError(value: unknown): string {
  const hint = artifactSchemaHint(value);
  if (hint !== null) {
    return hint;
  }

  const first = [...Value.Errors(ArtifactManifestSchema, value)][0];
  if (first === undefined) {
    return "Artifact manifest does not match schema";
  }

  const path = first.path.length > 0 ? `${first.path}: ` : "";
  return `${path}${first.message}`;
}

function decodeUtf8(buffer: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
}

function normalizeRepoPath(options: {
  path: string;
  label: string;
  allowRoot: boolean;
}): { ok: true; path: string } | { ok: false; error: ArtifactContractError } {
  const classification = classifyViewerPath(options.path);
  if (classification.kind === "rejected") {
    return {
      ok: false,
      error: { code: "invalid_path", message: `${options.label} is invalid` },
    };
  }
  if (!options.allowRoot && classification.normalized_path === "") {
    return {
      ok: false,
      error: { code: "invalid_path", message: `${options.label} cannot be repo root` },
    };
  }
  if (classification.normalized_path.split("/").some((segment) => segment.startsWith("."))) {
    return {
      ok: false,
      error: { code: "invalid_path", message: `${options.label} cannot use hidden paths` },
    };
  }

  return { ok: true, path: classification.normalized_path };
}

function validateServerEntry(entry: string): ArtifactContractError | null {
  if (entry.includes("\\") || entry.includes("#") || entry.startsWith("//")) {
    return { code: "invalid_entry", message: "Server artifact entry is not a safe HTTP path" };
  }

  let parsed: URL;
  try {
    parsed = new URL(entry, "http://artifact.invalid");
  } catch {
    return { code: "invalid_entry", message: "Server artifact entry is not a safe HTTP path" };
  }
  if (parsed.origin !== "http://artifact.invalid" || !entry.startsWith("/")) {
    return { code: "invalid_entry", message: "Server artifact entry is not a safe HTTP path" };
  }

  return null;
}

export function parseArtifactManifestContract(buffer: Buffer): ArtifactContractResult {
  if (buffer.byteLength > MAX_ARTIFACT_MANIFEST_BYTES) {
    return { ok: false, error: { code: "too_large", message: "Artifact manifest is too large" } };
  }

  const text = decodeUtf8(buffer);
  if (text === null) {
    return {
      ok: false,
      error: { code: "unsupported_encoding", message: "Artifact manifest must be UTF-8 JSON" },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Artifact manifest is not valid JSON";
    return { ok: false, error: { code: "invalid_json", message: detail } };
  }
  if (!Value.Check(ArtifactManifestSchema, parsed)) {
    return {
      ok: false,
      error: { code: "invalid_schema", message: firstSchemaError(parsed) },
    };
  }

  const manifest = parsed;
  const artifact = manifest.artifact;
  if (artifact.kind === "static") {
    const root = normalizeRepoPath({
      path: artifact.root,
      label: "Static artifact root",
      allowRoot: true,
    });
    if (!root.ok) {
      return root;
    }
    const entry = normalizeRepoPath({
      path: artifact.entry,
      label: "Static artifact entry",
      allowRoot: false,
    });
    if (!entry.ok) {
      return entry;
    }

    const entryRepoPath = root.path === "" ? entry.path : posix.join(root.path, entry.path);
    if (!HTML_ENTRY_PATTERN.test(entryRepoPath)) {
      return {
        ok: false,
        error: { code: "invalid_entry", message: "Static artifact entry must be an HTML file" },
      };
    }

    return {
      ok: true,
      declaration: {
        manifest,
        runtime: {
          kind: "static",
          root_path: root.path,
          entry_path: entry.path,
          entry_repo_path: entryRepoPath,
        },
      },
    };
  }

  const cwd = normalizeRepoPath({
    path: artifact.cwd,
    label: "Server artifact cwd",
    allowRoot: true,
  });
  if (!cwd.ok) {
    return cwd;
  }
  const entryError = validateServerEntry(artifact.entry);
  if (entryError !== null) {
    return { ok: false, error: entryError };
  }

  return {
    ok: true,
    declaration: {
      manifest,
      runtime: {
        kind: "server",
        cwd_path: cwd.path,
        entry_path: artifact.entry,
      },
    },
  };
}
