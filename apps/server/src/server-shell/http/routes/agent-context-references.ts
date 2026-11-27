import {
  REFERENCE_INDEX_PATH,
  WorkspaceOpsError,
  readReferenceFileEntries,
  readReferenceSummaryIndex,
  readViewerFile,
  referenceFileCategoryForPath,
  referenceMediaTypeForPath,
  referenceSummaryProjectionForEntry,
} from "../../../workspace-ops/index.js";
import { AgentContextBadRequestError } from "./agent-context-errors.js";
import type { HostProjectStore } from "../../../store/index.js";
import { readManagedReferenceSourcePaths } from "../../../collaboration-ingestion/index.js";

type AgentContextWorkspaceOptions = {
  store?: HostProjectStore;
  workspaceOps?: {
    workspaceRoot: string;
  };
  now?: () => Date;
};

export function localReferenceProvenance(
  path: string,
  managedPaths: ReadonlySet<string>,
): { origin: "local_reference" | "managed_snapshot"; verification: "local_only" } {
  return {
    origin: managedPaths.has(path) ? "managed_snapshot" : "local_reference",
    verification: "local_only",
  };
}

export function managedReferencePaths(options: AgentContextWorkspaceOptions): ReadonlySet<string> {
  return options.store === undefined
    ? new Set<string>()
    : readManagedReferenceSourcePaths(options.store.db);
}

function requireWorkspaceRoot(options: AgentContextWorkspaceOptions): string {
  if (options.workspaceOps === undefined) {
    throw new AgentContextBadRequestError("Workspace viewer is unavailable");
  }

  return options.workspaceOps.workspaceRoot;
}

export function mapReferenceUnavailableReason(error: WorkspaceOpsError): string {
  if (error.code === "not_found") {
    return "not_found";
  }
  if (error.code === "forbidden") {
    const reasonCode =
      typeof (error.details as { reason_code?: unknown } | undefined)?.reason_code === "string"
        ? (error.details as { reason_code: string }).reason_code
        : undefined;
    return reasonCode === "secret_like_path" ? "secret_like" : "restricted_path";
  }
  if (error.code === "validation_failed") {
    return "restricted_path";
  }

  throw error;
}

export function referenceListItems(options: AgentContextWorkspaceOptions) {
  const workspaceRoot = requireWorkspaceRoot(options);
  const summaries = readReferenceSummaryIndex({ workspaceRoot });
  const managedPaths = managedReferencePaths(options);
  return referenceEntries(options).map((entry) => {
    const category = referenceFileCategoryForPath(entry.path) ?? "file";
    const mediaType = referenceMediaTypeForPath(entry.path);
    const read = canReadReferenceText(options, entry.path);
    const summary = referenceSummaryProjectionForEntry({ entry, summaries });
    return {
      path: entry.path,
      name: entry.name,
      category,
      size_bytes: entry.size_bytes ?? 0,
      ...(mediaType === undefined ? {} : { media_type: mediaType }),
      ...(entry.extension === undefined ? {} : { extension: entry.extension }),
      summary,
      provenance: localReferenceProvenance(entry.path, managedPaths),
      ...read,
    };
  });
}

function unavailableReasonForContent(
  content: ReturnType<typeof readViewerFile>["content"],
): string | undefined {
  return content.kind === "text" ? undefined : content.reason;
}

function referenceEntries(options: AgentContextWorkspaceOptions) {
  const workspaceRoot = requireWorkspaceRoot(options);
  try {
    return readReferenceFileEntries({ workspaceRoot })
      .filter((entry) => entry.path !== REFERENCE_INDEX_PATH)
      .filter((entry) => referenceFileCategoryForPath(entry.path) !== undefined)
      .sort((left, right) => left.path.localeCompare(right.path, "en", { sensitivity: "base" }));
  } catch (error) {
    if (error instanceof WorkspaceOpsError && error.code === "not_found") {
      return [];
    }
    throw error;
  }
}

function canReadReferenceText(
  options: AgentContextWorkspaceOptions,
  path: string,
): {
  can_read_text: boolean;
  blocked_reason?: string;
} {
  try {
    const file = readViewerFile({
      workspaceRoot: requireWorkspaceRoot(options),
      path,
      maxBytes: 1,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    const reason = unavailableReasonForContent(file.content);
    return reason === undefined
      ? { can_read_text: true }
      : { can_read_text: false, blocked_reason: reason };
  } catch {
    return { can_read_text: false, blocked_reason: "restricted_path" };
  }
}
