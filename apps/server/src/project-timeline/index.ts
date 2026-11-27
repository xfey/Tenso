import {
  createEventRef,
  type ActivityRef,
  type EventRef,
  type TaskId,
  type WorkflowInvocationRef,
} from "@tutti/shared/ids";

import type { SqliteDatabase } from "../store/index.js";

export type ProjectTimelineEventKind =
  | "context_sync"
  | "reference_summary"
  | "promotion_reconcile";

export type ProjectTimelineEventStatus = "completed" | "failed";

export type ProjectTimelineEventItem = {
  id: string;
  kind: "procedure" | "promotion";
  occurred_at: string;
  title: string;
  status: ProjectTimelineEventStatus;
  summary?: string;
  activity_ref?: ActivityRef;
  workflow_ref?: WorkflowInvocationRef;
  task_id?: TaskId;
  commit_oid?: string;
  commit_short_oid?: string;
  meta?: string[];
};

export type ProjectTimelineEventInput = {
  event_kind: ProjectTimelineEventKind;
  status: ProjectTimelineEventStatus;
  summary?: string;
  activity_ref?: ActivityRef;
  workflow_ref?: WorkflowInvocationRef;
  task_id?: TaskId;
  commit_oid?: string;
  meta?: string[];
  now?: () => Date;
};

type ProjectTimelineEventRow = {
  id: EventRef;
  event_kind: ProjectTimelineEventKind;
  status: ProjectTimelineEventStatus;
  summary: string | null;
  activity_ref: ActivityRef | null;
  workflow_ref: WorkflowInvocationRef | null;
  task_id: TaskId | null;
  commit_oid: string | null;
  meta_json: string;
  occurred_at: string;
};

function parseMeta(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  } catch {
    return [];
  }
}

function titleForEvent(row: ProjectTimelineEventRow): string {
  if (row.event_kind === "context_sync") {
    return row.status === "failed" ? "Docs sync failed" : "Docs sync completed";
  }
  if (row.event_kind === "reference_summary") {
    return row.status === "failed"
      ? "Reference summary refresh failed"
      : "Reference summaries refreshed";
  }

  return row.status === "failed" ? "Promotion reconcile failed" : "Promotion reconciled";
}

function kindForEvent(row: ProjectTimelineEventRow): ProjectTimelineEventItem["kind"] {
  return row.event_kind === "promotion_reconcile" ? "promotion" : "procedure";
}

export function recordProjectTimelineEvent(
  db: SqliteDatabase,
  input: ProjectTimelineEventInput,
): EventRef {
  const id = createEventRef();
  const occurredAt = (input.now ?? (() => new Date()))().toISOString();
  const meta = input.meta?.filter((item) => item.trim() !== "") ?? [];
  db.prepare<
    [
      EventRef,
      ProjectTimelineEventKind,
      ProjectTimelineEventStatus,
      string | null,
      ActivityRef | null,
      WorkflowInvocationRef | null,
      TaskId | null,
      string | null,
      string,
      string,
    ],
    never
  >(
    `
      INSERT INTO project_timeline_events (
        id,
        event_kind,
        status,
        summary,
        activity_ref,
        workflow_ref,
        task_id,
        commit_oid,
        meta_json,
        occurred_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    id,
    input.event_kind,
    input.status,
    input.summary ?? null,
    input.activity_ref ?? null,
    input.workflow_ref ?? null,
    input.task_id ?? null,
    input.commit_oid ?? null,
    JSON.stringify(meta),
    occurredAt,
  );

  return id;
}

export function readProjectTimelineEventItems(
  db: SqliteDatabase,
  options: { limit?: number } = {},
): ProjectTimelineEventItem[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)));
  const rows = db
    .prepare<[number], ProjectTimelineEventRow>(
      `
        SELECT
          id,
          event_kind,
          status,
          summary,
          activity_ref,
          workflow_ref,
          task_id,
          commit_oid,
          meta_json,
          occurred_at
        FROM project_timeline_events
        ORDER BY occurred_at DESC, id DESC
        LIMIT ?
      `,
    )
    .all(limit);

  return rows.map((row): ProjectTimelineEventItem => {
    const meta = parseMeta(row.meta_json);
    const item: ProjectTimelineEventItem = {
      id: `event:${row.id}`,
      kind: kindForEvent(row),
      occurred_at: row.occurred_at,
      title: titleForEvent(row),
      status: row.status,
    };
    if (row.summary !== null && row.summary.trim() !== "") {
      item.summary = row.summary;
    }
    if (row.activity_ref !== null) {
      item.activity_ref = row.activity_ref;
    }
    if (row.workflow_ref !== null) {
      item.workflow_ref = row.workflow_ref;
    }
    if (row.task_id !== null) {
      item.task_id = row.task_id;
    }
    if (row.commit_oid !== null && row.commit_oid.trim() !== "") {
      item.commit_oid = row.commit_oid;
      item.commit_short_oid = row.commit_oid.slice(0, 12);
    }
    if (meta.length > 0) {
      item.meta = meta;
    }

    return item;
  });
}
