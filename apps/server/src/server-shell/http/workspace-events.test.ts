import { createMessageId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { WorkspaceEventBus } from "./workspace-events.js";

function createClock(start: string): { now: () => Date; advance: (ms: number) => void } {
  let currentMs = Date.parse(start);

  return {
    now: () => new Date(currentMs),
    advance: (ms: number) => {
      currentMs += ms;
    },
  };
}

describe("WorkspaceEventBus", () => {
  it("publishes replayable events to live subscribers and replay buffer", () => {
    const clock = createClock("2026-05-18T00:00:00.000Z");
    const bus = new WorkspaceEventBus({
      now: clock.now,
      initialCursor: "cursor-0",
      createEventId: () => "evt-1",
    });
    const liveFrames: string[] = [];
    const unsubscribe = bus.subscribe((frame) => {
      liveFrames.push(frame);
    });

    const event = bus.publish({
      event_type: "message.created",
      payload: {
        message: {
          id: createMessageId(),
          scope: { kind: "main_chat" },
          author: { kind: "human", display_name: "Ada" },
          message_kind: "user_text",
          body: "hello",
          created_at: "2026-05-18T00:00:00.000Z",
        },
      },
      invalidates: [{ kind: "messages", scope: "main_chat" }],
    });
    unsubscribe();

    expect(event.event_id).toBe("evt-1");
    expect(bus.currentEventCursor()).toBe("evt-1");
    expect(liveFrames).toHaveLength(1);
    expect(liveFrames[0]).toContain("event: message.created");
    expect(bus.replayAfter("cursor-0")).toMatchObject({
      status: "replayed",
      replayed_event_count: 1,
    });
  });

  it("formats replay miss and connection ready control frames without storing them", () => {
    const clock = createClock("2026-05-18T00:00:00.000Z");
    const bus = new WorkspaceEventBus({
      now: clock.now,
      initialCursor: "cursor-0",
    });
    const replay = bus.replayAfter("unknown-cursor");
    const miss = bus.formatReplayMissFrame("refresh");
    const ready = bus.formatConnectionReadyFrame({
      requestedCursor: "unknown-cursor",
      replay,
    });

    expect(replay).toMatchObject({ status: "missed" });
    expect(miss).toContain("event: query.invalidate");
    expect(miss).toContain('"reason":"replay_missed"');
    expect(miss).toContain('"kind":"all"');
    expect(ready).toContain("event: connection.ready");
    expect(ready).toContain('"requested_cursor":"unknown-cursor"');
    expect(ready).toContain('"current_event_cursor":"cursor-0"');
    expect(bus.currentEventCursor()).toBe("cursor-0");
  });
});

it("detaches a broken subscriber without losing replay or blocking other browsers", () => {
  const bus = new WorkspaceEventBus();
  const cursor = bus.currentEventCursor();
  let brokenCalls = 0;
  const frames: string[] = [];
  bus.subscribe(() => {
    brokenCalls++;
    throw new Error("socket closed");
  });
  bus.subscribe((frame) => frames.push(frame));
  for (let i = 0; i < 2; i++)
    expect(() =>
      bus.publish({
        event_type: "query.invalidate",
        payload: { reason: "changed" },
        invalidates: [{ kind: "all" }],
      }),
    ).not.toThrow();
  expect(brokenCalls).toBe(1);
  expect(frames).toHaveLength(2);
  expect(bus.replayAfter(cursor)).toMatchObject({ status: "replayed", replayed_event_count: 2 });
});
