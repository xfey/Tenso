export type RepositoryPathMetadataRejectReason =
  | "absolute_path"
  | "parent_traversal"
  | "private_tutti_path"
  | "git_path"
  | "control_character";

export type RepositoryPathMetadataClassification =
  | {
      kind: "allowed";
      normalized_path: string;
      path_kind: "root" | "project_relative";
    }
  | {
      kind: "rejected";
      reason_code: RepositoryPathMetadataRejectReason;
      normalized_path?: string;
    };

export type ViewerPathRejectReason = RepositoryPathMetadataRejectReason | "secret_like_path";

export type ViewerPathClassification =
  | Extract<RepositoryPathMetadataClassification, { kind: "allowed" }>
  | {
      kind: "rejected";
      reason_code: ViewerPathRejectReason;
      normalized_path?: string;
    };

const WINDOWS_ABSOLUTE_PATH_PATTERN = /^[A-Za-z]:[\\/]/u;

const SECRET_FILE_NAMES = new Set([
  ".env",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".ssh",
  "credentials.json",
  "credential.json",
  "secrets.json",
  "secret.json",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
]);

const SECRET_FILE_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".kdbx"] as const;

function isAbsolutePath(path: string): boolean {
  return (
    path.startsWith("/") ||
    path.startsWith("\\\\") ||
    path.startsWith("//") ||
    WINDOWS_ABSOLUTE_PATH_PATTERN.test(path)
  );
}

function isSecretLikeSegment(segment: string): boolean {
  const lower = segment.toLowerCase();

  return (
    SECRET_FILE_NAMES.has(lower) ||
    lower.startsWith(".env.") ||
    SECRET_FILE_EXTENSIONS.some((extension) => lower.endsWith(extension))
  );
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) {
      return true;
    }
  }

  return false;
}

export function classifyRepositoryPathMetadata(path: string): RepositoryPathMetadataClassification {
  if (hasControlCharacter(path)) {
    return { kind: "rejected", reason_code: "control_character" };
  }

  if (path === "" || path === ".") {
    return { kind: "allowed", normalized_path: "", path_kind: "root" };
  }

  if (isAbsolutePath(path)) {
    return { kind: "rejected", reason_code: "absolute_path" };
  }

  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }

    if (segment === "..") {
      return { kind: "rejected", reason_code: "parent_traversal" };
    }

    const lower = segment.toLowerCase();
    if (lower === ".git") {
      return { kind: "rejected", reason_code: "git_path" };
    }

    if (lower === ".tutti") {
      return { kind: "rejected", reason_code: "private_tutti_path" };
    }

    segments.push(segment);
  }

  const normalizedPath = segments.join("/");
  return {
    kind: "allowed",
    normalized_path: normalizedPath,
    path_kind: normalizedPath === "" ? "root" : "project_relative",
  };
}

export function classifyViewerPath(path: string): ViewerPathClassification {
  if (hasControlCharacter(path)) {
    return { kind: "rejected", reason_code: "control_character" };
  }

  const classification = classifyRepositoryPathMetadata(path.trim());
  if (classification.kind === "rejected") {
    return classification;
  }

  if (classification.normalized_path.split("/").some(isSecretLikeSegment)) {
    return {
      kind: "rejected",
      reason_code: "secret_like_path",
    };
  }

  return classification;
}

export function isViewerPathAllowed(path: string): boolean {
  return classifyViewerPath(path).kind === "allowed";
}
