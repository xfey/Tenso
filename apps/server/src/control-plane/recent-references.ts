import type { MessageId } from "@tutti/shared/ids";
import type { MessageReferenceFileRef } from "@tutti/shared/schemas/api";

import {
  readMessageProjectionById,
  readScratchpadReceiptSourceRefs,
} from "../collaboration-state/index.js";
import type { ScratchpadSourceRefInput } from "../collaboration-state/types.js";
import type { SqliteDatabase } from "../store/index.js";
import { readReferenceSummaryEntries } from "../workspace-ops/index.js";
import type { RecentReferenceContext } from "./reference-context-types.js";

export type RecentReferenceSource = MessageReferenceFileRef & {
  message_id: MessageId;
};

export function readRecentReferenceSources(
  db: SqliteDatabase,
  sourceRefs: Array<Pick<ScratchpadSourceRefInput, "message_id">>,
): RecentReferenceSource[] {
  const sources: RecentReferenceSource[] = [];
  const seen = new Set<string>();
  for (const sourceRef of sourceRefs) {
    const message = readMessageProjectionById(db, sourceRef.message_id);
    const reference = message?.refs?.reference_file;
    if (
      message?.author.kind !== "human" ||
      reference === undefined ||
      reference.source !== "human_upload"
    ) {
      continue;
    }
    const identity = `${reference.path}\u0000${reference.blob_oid ?? ""}`;
    if (seen.has(identity)) {
      continue;
    }
    seen.add(identity);
    sources.push({ message_id: sourceRef.message_id, ...reference });
  }

  return sources;
}

export function readPendingRecentReferenceSummaryPaths(options: {
  workspaceRoot: string;
  sources: RecentReferenceSource[];
  now: () => Date;
}): string[] {
  const paths = [...new Set(options.sources.map((source) => source.path))];
  if (paths.length === 0) {
    return [];
  }
  const entries = new Map(
    readReferenceSummaryEntries({
      workspaceRoot: options.workspaceRoot,
      paths,
      now: options.now,
    }).map((entry) => [entry.path, entry]),
  );
  const pending = new Set<string>();
  for (const source of options.sources) {
    const entry = entries.get(source.path);
    if (
      source.blob_oid === undefined ||
      entry === undefined ||
      entry.blob_oid !== source.blob_oid
    ) {
      continue;
    }
    if (entry.summary.status === "missing" || entry.summary.status === "stale") {
      pending.add(source.path);
    }
  }

  return [...pending];
}

export function materializeRecentReferences(options: {
  workspaceRoot: string;
  sources: RecentReferenceSource[];
  now: () => Date;
}): RecentReferenceContext[] {
  const paths = [...new Set(options.sources.map((source) => source.path))];
  const entries = new Map(
    paths.length === 0
      ? []
      : readReferenceSummaryEntries({
          workspaceRoot: options.workspaceRoot,
          paths,
          now: options.now,
        }).map((entry) => [entry.path, entry]),
  );

  return options.sources.map((source) => {
    const entry = entries.get(source.path);
    if (source.blob_oid === undefined) {
      return unavailableRecentReference(source, "source_blob_unavailable");
    }
    if (entry === undefined) {
      return unavailableRecentReference(source, "reference_unavailable");
    }
    if (entry.blob_oid !== source.blob_oid) {
      return unavailableRecentReference(source, "reference_source_changed");
    }
    if (entry.summary.status === "available" && entry.summary.text !== undefined) {
      return {
        path: source.path,
        name: source.name,
        summary: { status: "available", text: entry.summary.text },
      };
    }
    if (entry.summary.status === "unavailable") {
      return unavailableRecentReference(
        source,
        entry.summary.unavailable_reason ?? "summary_unavailable",
      );
    }
    return unavailableRecentReference(source, "summary_not_ready");
  });
}

export function materializeWorkflowRecentReferences(options: {
  db: SqliteDatabase;
  workspaceRoot: string;
  workflowRef: string;
  now: () => Date;
}): RecentReferenceContext[] {
  return materializeRecentReferences({
    workspaceRoot: options.workspaceRoot,
    sources: readRecentReferenceSources(
      options.db,
      readScratchpadReceiptSourceRefs(options.db, options.workflowRef),
    ),
    now: options.now,
  });
}

function unavailableRecentReference(
  source: RecentReferenceSource,
  reason: string,
): RecentReferenceContext {
  return {
    path: source.path,
    name: source.name,
    summary: { status: "unavailable", reason },
  };
}
