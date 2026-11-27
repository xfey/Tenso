import type { ExecutionStatusProjection, ProjectNotification } from "@tutti/shared/schemas/api";
import type { SqliteDatabase } from "../../store/index.js";
import type { WorkspaceEventBus } from "../http/workspace-events.js";

export function notificationFromStatus(
  status: ExecutionStatusProjection,
): ProjectNotification | null {
  if (status.blocked_by)
    return {
      source_ref:
        status.blocked_by.kind === "clarification"
          ? status.blocked_by.round_id
          : status.blocked_by.approval_id,
      kind: "needs_reply",
      occurred_at: status.updated_at,
    };
  const conclusion = status.last_conclusion;
  const ref = conclusion?.activity_ref ?? conclusion?.workflow_ref;
  if (!conclusion || !ref) return null;
  if (status.status === "failed" && conclusion.kind === "failed")
    return { source_ref: ref, kind: "failed", occurred_at: conclusion.occurred_at };
  if (status.status === "idle" && conclusion.kind === "completed" && conclusion.task_id)
    return { source_ref: ref, kind: "completed", occurred_at: conclusion.occurred_at };
  if (status.status === "pending" && conclusion.kind === "needs_human")
    return { source_ref: ref, kind: "needs_reply", occurred_at: conclusion.occurred_at };
  return null;
}
/** Durable delivery with a short settling period. Retry/progress events are never
 * sent, and a resumed task cancels an unsettled failure/completion notice. */
export function createProjectNotificationReporter(options: {
  db: SqliteDatabase;
  events: WorkspaceEventBus;
  status: () => ExecutionStatusProjection;
  send: (events: ProjectNotification[]) => Promise<void>;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  let closed = false,
    running: Promise<void> | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    attempts = 0;
  function schedule(ms: number) {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, ms);
    timer.unref();
  }
  const unsubscribe = options.events.observe((event) => {
    if (event.event_type !== "execution_status.changed" || closed) return;
    const notice = notificationFromStatus(options.status());
    if (!notice) return;
    const changed = options.db
      .prepare(
        "INSERT OR IGNORE INTO project_notification_outbox(source_ref,kind,occurred_at) VALUES (?,?,?)",
      )
      .run(notice.source_ref, notice.kind, notice.occurred_at).changes;
    if (changed) schedule(notice.kind === "failed" ? 30_000 : 5000);
  });
  async function drain() {
    if (closed || !options.db.open) return;
    options.db
      .prepare("DELETE FROM project_notification_outbox WHERE occurred_at<?")
      .run(new Date(now().getTime() - 86400_000).toISOString());
    const rows = options.db
      .prepare<
        [],
        ProjectNotification
      >("SELECT source_ref,kind,occurred_at FROM project_notification_outbox WHERE sent=0 ORDER BY rowid LIMIT 10")
      .all();
    if (!rows.length) return;
    const current = notificationFromStatus(options.status());
    const ready: ProjectNotification[] = [];
    for (const row of rows) {
      if (!current || current.source_ref !== row.source_ref || current.kind !== row.kind) {
        options.db
          .prepare("UPDATE project_notification_outbox SET sent=1 WHERE source_ref=? AND kind=?")
          .run(row.source_ref, row.kind);
        continue;
      }
      const remaining =
        Date.parse(row.occurred_at) + (row.kind === "failed" ? 30_000 : 5000) - now().getTime();
      if (remaining > 0) {
        schedule(remaining);
        continue;
      }
      ready.push(row);
    }
    if (!ready.length) return;
    try {
      await options.send(ready);
      if (!options.db.open) return;
      for (const row of ready)
        options.db
          .prepare("UPDATE project_notification_outbox SET sent=1 WHERE source_ref=? AND kind=?")
          .run(row.source_ref, row.kind);
      attempts = 0;
    } catch {
      schedule(Math.min(900_000, 15_000 * 2 ** Math.min(attempts++, 6)));
    }
  }
  function flush() {
    running ??= drain()
      .catch(() => {
        schedule(30_000);
      })
      .finally(() => {
        running = undefined;
        // A new status may arrive while a slow delivery is in flight, or the
        // first batch may contain only superseded records after a restart.
        if (
          !closed &&
          !timer &&
          options.db.open &&
          options.db.prepare("SELECT 1 FROM project_notification_outbox WHERE sent=0 LIMIT 1").get()
        )
          schedule(1000);
      });
    return running;
  }
  return {
    flush,
    start() {
      schedule(5000);
    },
    async close() {
      closed = true;
      unsubscribe();
      if (timer) clearTimeout(timer);
      await running;
    },
  };
}
