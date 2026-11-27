import type { QueryInvalidateEventPayload } from "@tutti/shared/schemas/api";

import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import {
  REFERENCE_DIRECTORY_PATH,
  writeManagedReferenceSnapshot,
  type WriteManagedReferenceSnapshotResult,
} from "../workspace-ops/index.js";

import type { ReferenceSummaryStarter } from "./types.js";

export type IngestManagedReferenceSnapshotOptions = {
  workspaceRoot: string;
  events: WorkspaceEventBus;
  path: string;
  content: Buffer;
  expectedBlobOid?: string;
  note?: string;
  referenceSummaries?: ReferenceSummaryStarter;
  now?: () => Date;
};

export function publishManagedReferenceSnapshotChanged(options: {
  events: WorkspaceEventBus;
  path: string;
  referenceSummaries?: ReferenceSummaryStarter;
}): void {
  options.events.publish<QueryInvalidateEventPayload>({
    event_type: "query.invalidate",
    payload: {
      reason: "viewer_changed",
      message: "Reference snapshot changed.",
    },
    invalidates: [
      { kind: "viewer", path: REFERENCE_DIRECTORY_PATH },
      { kind: "execution_status" },
      { kind: "workspace" },
      { kind: "bootstrap" },
    ],
  });
  options.referenceSummaries?.start([options.path]);
}

/**
 * Applies content that a trusted platform adapter has already normalized.
 *
 * External source identity, revision discovery, download credentials and
 * retries stay in the adapter. This service owns only the Host-side snapshot
 * write, Reference invalidation and summary request.
 */
export function ingestManagedReferenceSnapshot(
  options: IngestManagedReferenceSnapshotOptions,
): WriteManagedReferenceSnapshotResult {
  const result = writeManagedReferenceSnapshot({
    workspaceRoot: options.workspaceRoot,
    path: options.path,
    content: options.content,
    ...(options.expectedBlobOid === undefined ? {} : { expectedBlobOid: options.expectedBlobOid }),
    ...(options.note === undefined ? {} : { note: options.note }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  if (result.disposition !== "unchanged") {
    publishManagedReferenceSnapshotChanged({
      events: options.events,
      path: result.file.path,
      ...(options.referenceSummaries === undefined
        ? {}
        : { referenceSummaries: options.referenceSummaries }),
    });
  }

  return result;
}
