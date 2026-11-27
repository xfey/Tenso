import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { createActivityRef, createProjectId, createTaskId } from "@tutti/shared/ids";
import type { ExecutionStatusProjection, ProjectNotification } from "@tutti/shared/schemas/api";
import { openHostProjectStore } from "../../store/index.js";
import { WorkspaceEventBus } from "../http/workspace-events.js";
import {
  createProjectNotificationReporter,
  notificationFromStatus,
} from "./project-notifications.js";

it("waits for final status, cancels temporary failures, persists offline delivery and deduplicates", async () => {
  const root = mkdtempSync(join(tmpdir(), "tenso-notifications-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: fileURLToPath(new URL("../../../migrations", import.meta.url)),
  });
  let now = new Date("2026-10-23T00:00:00.000Z");
  let status: ExecutionStatusProjection = {
    status: "idle",
    summary: "",
    updated_at: now.toISOString(),
  };
  const events = new WorkspaceEventBus(),
    send = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const options = { db: store.db, events, status: () => status, send, now: () => now };
  let reporter = createProjectNotificationReporter(options);
  const activity = createActivityRef(),
    task = createTaskId();
  const publish = () =>
    events.publish({
      event_type: "execution_status.changed",
      payload: { execution_status: status },
      invalidates: [{ kind: "execution_status" }],
    });
  try {
    status = {
      ...status,
      status: "failed",
      last_conclusion: {
        summary: "private",
        kind: "failed",
        activity_ref: activity,
        task_id: task,
        occurred_at: now.toISOString(),
      },
    };
    publish();
    await reporter.flush();
    expect(send).not.toHaveBeenCalled();
    status = { status: "running", summary: "Retrying", updated_at: now.toISOString() };
    now = new Date(now.getTime() + 31_000);
    await reporter.flush();
    expect(send).not.toHaveBeenCalled();
    status = {
      status: "idle",
      summary: "private task result",
      updated_at: now.toISOString(),
      last_conclusion: {
        summary: "private",
        kind: "completed",
        activity_ref: activity,
        task_id: task,
        occurred_at: now.toISOString(),
      },
    };
    publish();
    expect(
      JSON.stringify(store.db.prepare("SELECT * FROM project_notification_outbox").all()),
    ).not.toContain("private");
    now = new Date(now.getTime() + 6000);
    await reporter.flush();
    expect(send).toHaveBeenCalledTimes(1);
    await reporter.close();
    reporter = createProjectNotificationReporter(options);
    await reporter.flush();
    expect(send).toHaveBeenCalledTimes(2);
    publish();
    await reporter.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      notificationFromStatus({
        status: "idle",
        summary: "",
        updated_at: now.toISOString(),
        last_conclusion: {
          summary: "private",
          kind: "completed",
          activity_ref: createActivityRef(),
          occurred_at: now.toISOString(),
        },
      }),
    ).toBeNull();
  } finally {
    await reporter.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("drains stale restart batches and notices queued during a slow delivery", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-23T00:00:00.000Z"));
  const root = mkdtempSync(join(tmpdir(), "tenso-notification-queue-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: fileURLToPath(new URL("../../../migrations", import.meta.url)),
  });
  let status: ExecutionStatusProjection = {
    status: "idle",
    summary: "",
    updated_at: new Date().toISOString(),
  };
  const events = new WorkspaceEventBus();
  const send = vi
    .fn<(events: ProjectNotification[]) => Promise<void>>()
    .mockResolvedValue(undefined);
  const reporter = createProjectNotificationReporter({
    db: store.db,
    events,
    status: () => status,
    send,
  });
  let release: (() => void) | undefined;
  const complete = () => {
    const ref = createActivityRef();
    status = {
      status: "idle",
      summary: "",
      updated_at: new Date().toISOString(),
      last_conclusion: {
        kind: "completed",
        summary: "",
        activity_ref: ref,
        task_id: createTaskId(),
        occurred_at: new Date().toISOString(),
      },
    };
    events.publish({
      event_type: "execution_status.changed",
      payload: { execution_status: status },
      invalidates: [{ kind: "execution_status" }],
    });
    return ref;
  };
  try {
    for (let i = 0; i < 11; i++) complete();
    const latest = complete();
    await vi.advanceTimersByTimeAsync(6000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0][0]!.source_ref).toBe(latest);
    send.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    complete();
    await vi.advanceTimersByTimeAsync(5000);
    const next = complete();
    await vi.advanceTimersByTimeAsync(5000);
    release!();
    await reporter.flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2]![0][0]!.source_ref).toBe(next);
    expect(
      store.db.prepare("SELECT 1 FROM project_notification_outbox WHERE sent=0").get(),
    ).toBeUndefined();
  } finally {
    release?.();
    await reporter.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
    vi.useRealTimers();
  }
});
