import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  applyStoreMigrations,
  loadStoreMigrations,
  openHostProjectDatabase,
  type HostProjectStore,
} from "../store/index.js";
import { enqueueControlPlaneIntent, readControlPlaneIntent } from "./dispatch-intents.js";
import { ControlPlaneIntentDispatcher, type IntentRuntimeTerminal } from "./intent-dispatcher.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("ControlPlaneIntentDispatcher", () => {
  it("retains lane-busy work and settles the same claimed intent after runtime terminal", async () => {
    const db = openHostProjectDatabase({ databasePath: ":memory:" });
    applyStoreMigrations(db, loadStoreMigrations(migrationsDirectory));
    const store = { db } as HostProjectStore;
    let now = new Date("2026-08-21T00:00:00.000Z");
    let starts = 0;
    let terminal: ((result?: IntentRuntimeTerminal) => void) | undefined;
    const dispatcher = new ControlPlaneIntentDispatcher({
      store,
      now: () => now,
      busyRetryMs: 500,
      handler: (_intent, runtime) => {
        starts += 1;
        if (starts === 1) {
          return { kind: "busy" };
        }
        terminal = runtime.terminal;
        return { kind: "accepted" };
      },
    });
    try {
      const { intent } = enqueueControlPlaneIntent(db, {
        kind: "task_compile_continuation",
        ownerKind: "clarification_round",
        ownerRef: "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        dedupeKey: "task_compile_continuation:clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        lane: "foreground",
        now: () => now,
      });

      dispatcher.wake();
      await flushMicrotasks();
      expect(readControlPlaneIntent(db, intent.intent_id)).toMatchObject({
        state: "pending",
        attempt_count: 1,
      });

      now = new Date("2026-08-21T00:00:00.600Z");
      dispatcher.wake();
      await flushMicrotasks();
      expect(readControlPlaneIntent(db, intent.intent_id)).toMatchObject({
        state: "running",
        attempt_count: 2,
      });

      terminal?.();
      await flushMicrotasks();
      expect(readControlPlaneIntent(db, intent.intent_id)).toMatchObject({
        state: "completed",
      });
    } finally {
      dispatcher.dispose();
      db.close();
    }
  });
});

it.each([false, true])(
  "retries only failed terminal persistence, including synchronous terminal=%s",
  async (synchronous) => {
    vi.useFakeTimers();
    const db = openHostProjectDatabase({ databasePath: ":memory:" });
    applyStoreMigrations(db, loadStoreMigrations(migrationsDirectory));
    let now = new Date("2026-10-20T00:00:00Z");
    let starts = 0;
    let terminal: ((result?: IntentRuntimeTerminal) => void) | undefined;
    const errors: unknown[] = [];
    const dispatcher = new ControlPlaneIntentDispatcher({
      store: { db } as HostProjectStore,
      now: () => now,
      reconciliationIntervalMs: 10,
      onError: (error) => {
        errors.push(error);
        throw new Error("diagnostic unavailable");
      },
      handler: (_intent, runtime) => {
        starts++;
        terminal = runtime.terminal;
        if (synchronous)
          runtime.terminal({ state: "failed", errorCode: "provider_request_rejected" });
        return { kind: "accepted" };
      },
    });
    try {
      const { intent } = enqueueControlPlaneIntent(db, {
        kind: "task_compile_start",
        ownerKind: "task_compile",
        ownerRef: "fixture",
        dedupeKey: "compile:fixture",
        lane: "foreground",
        now: () => now,
      });
      db.exec(
        "CREATE TRIGGER fail_terminal BEFORE UPDATE OF state ON control_plane_intents WHEN NEW.state IN ('completed','failed','cancelled') BEGIN SELECT RAISE(ABORT,'transient persistence failure'); END",
      );
      dispatcher.start();
      await flushMicrotasks();
      expect(() =>
        terminal?.({ state: "failed", errorCode: "provider_request_rejected" }),
      ).not.toThrow();
      terminal?.({ state: "completed" });
      expect(readControlPlaneIntent(db, intent.intent_id)?.state).toBe("running");
      now = new Date(now.getTime() + 60000);
      await vi.advanceTimersByTimeAsync(20);
      expect(starts).toBe(1);
      expect(errors.length).toBeGreaterThan(0);
      db.exec("DROP TRIGGER fail_terminal");
      dispatcher.wake();
      await flushMicrotasks();
      expect(readControlPlaneIntent(db, intent.intent_id)).toMatchObject({
        state: "failed",
        last_error_code: "provider_request_rejected",
        attempt_count: 1,
      });
      expect(starts).toBe(1);
    } finally {
      dispatcher.dispose();
      db.close();
      vi.useRealTimers();
    }
  },
);

it("keeps a live runtime claim when the running-state write temporarily fails", async () => {
  vi.useFakeTimers();
  const db = openHostProjectDatabase({ databasePath: ":memory:" });
  applyStoreMigrations(db, loadStoreMigrations(migrationsDirectory));
  let now = new Date("2026-10-20T00:00:00Z");
  let starts = 0;
  let terminal: (() => void) | undefined;
  const dispatcher = new ControlPlaneIntentDispatcher({
    store: { db } as HostProjectStore,
    now: () => now,
    reconciliationIntervalMs: 10,
    handler: (_intent, runtime) => {
      starts++;
      terminal = runtime.terminal;
      return { kind: "accepted" };
    },
  });
  try {
    const { intent } = enqueueControlPlaneIntent(db, {
      kind: "task_compile_start",
      ownerKind: "task_compile",
      ownerRef: "fixture",
      dedupeKey: "compile:fixture",
      lane: "foreground",
      now: () => now,
    });
    db.exec(
      "CREATE TRIGGER fail_running BEFORE UPDATE OF state ON control_plane_intents WHEN NEW.state='running' BEGIN SELECT RAISE(ABORT,'transient write failure'); END",
    );
    dispatcher.start();
    await flushMicrotasks();
    expect(readControlPlaneIntent(db, intent.intent_id)?.state).toBe("claimed");
    now = new Date(now.getTime() + 60000);
    await vi.advanceTimersByTimeAsync(20);
    expect(starts).toBe(1);
    terminal?.();
    await flushMicrotasks();
    expect(readControlPlaneIntent(db, intent.intent_id)).toMatchObject({
      state: "completed",
      attempt_count: 1,
    });
  } finally {
    dispatcher.dispose();
    db.close();
    vi.useRealTimers();
  }
});
