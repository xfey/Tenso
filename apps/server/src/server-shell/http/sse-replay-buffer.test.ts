import { describe, expect, it } from "vitest";

import { WorkspaceSseReplayBuffer, WorkspaceSseReplayBufferRegistry } from "./sse-replay-buffer.js";

function createClock(startMs: number): { now: () => Date; advance: (ms: number) => void } {
  let currentMs = startMs;

  return {
    now: () => new Date(currentMs),
    advance: (ms: number) => {
      currentMs += ms;
    },
  };
}

function event(eventId: string, message: string) {
  return {
    event_id: eventId,
    event_type: "query.invalidate" as const,
    occurred_at: "2026-04-30T00:00:00.000Z",
    payload: {
      message,
    },
    invalidates: [{ kind: "all" as const }],
  };
}

describe("Workspace SSE replay buffer", () => {
  it("stores redacted SSE frames and replays events after a cursor", () => {
    const buffer = new WorkspaceSseReplayBuffer();

    buffer.append(event("evt-1", "ready"));
    buffer.append(event("evt-2", "sk-proj-example-secret"));
    buffer.append(event("evt-3", "/Users/example/.tutti/auth.json"));

    const replay = buffer.replayAfter("evt-1");

    expect(replay.status).toBe("replayed");
    expect(replay.replayed_event_count).toBe(2);
    expect(replay.frames.map((frame) => frame.event_id)).toEqual(["evt-2", "evt-3"]);
    expect(replay.frames.map((frame) => frame.frame).join("\n")).toContain(
      "[REDACTED:provider_api_key]",
    );
    expect(replay.frames.map((frame) => frame.frame).join("\n")).toContain(
      "[REDACTED:local_path]",
    );
    expect(replay.frames.map((frame) => frame.frame).join("\n")).not.toContain(
      "sk-proj-example-secret",
    );
    expect(replay.frames.map((frame) => frame.frame).join("\n")).not.toContain("/Users/example");
  });

  it("trims old events by max_events and reports old cursors as replay misses", () => {
    const buffer = new WorkspaceSseReplayBuffer({
      policy: { retention_seconds: 300, max_events: 2 },
    });

    buffer.append(event("evt-1", "one"));
    buffer.append(event("evt-2", "two"));
    buffer.append(event("evt-3", "three"));

    expect(buffer.size).toBe(2);
    expect(buffer.currentEventCursor()).toBe("evt-3");
    expect(buffer.replayAfter("evt-1")).toEqual({
      status: "missed",
      frames: [],
      replayed_event_count: 0,
      reason: "cursor_not_found",
    });
    expect(buffer.replayAfter("evt-2")).toMatchObject({
      status: "replayed",
      replayed_event_count: 1,
    });
  });

  it("trims events outside the retention window", () => {
    const clock = createClock(Date.parse("2026-04-30T00:00:00.000Z"));
    const buffer = new WorkspaceSseReplayBuffer({
      policy: { retention_seconds: 1, max_events: 1000 },
      now: clock.now,
    });

    buffer.append(event("evt-1", "one"));
    clock.advance(1500);
    buffer.append(event("evt-2", "two"));

    expect(buffer.size).toBe(1);
    expect(buffer.replayAfter("evt-1")).toEqual({
      status: "missed",
      frames: [],
      replayed_event_count: 0,
      reason: "cursor_not_found",
    });
  });

  it("distinguishes missing cursor from empty buffer and rejects connection-local events", () => {
    const buffer = new WorkspaceSseReplayBuffer();

    expect(buffer.replayAfter(undefined)).toEqual({
      status: "not_requested",
      frames: [],
      replayed_event_count: 0,
    });
    expect(buffer.replayAfter("evt-1")).toEqual({
      status: "missed",
      frames: [],
      replayed_event_count: 0,
      reason: "empty_buffer",
    });
    expect(() => {
      buffer.append({
        event_id: "evt-1",
        event_type: "connection.ready",
        occurred_at: "2026-04-30T00:00:00.000Z",
        payload: {},
      });
    }).toThrow("connection.ready");
  });

  it("keeps buffers scoped by workspace key", () => {
    const registry = new WorkspaceSseReplayBufferRegistry();

    registry.get("workspace-a").append(event("evt-a", "a"));
    registry.get("workspace-b").append(event("evt-b", "b"));

    expect(registry.get("workspace-a").currentEventCursor()).toBe("evt-a");
    expect(registry.get("workspace-b").currentEventCursor()).toBe("evt-b");
  });
});
