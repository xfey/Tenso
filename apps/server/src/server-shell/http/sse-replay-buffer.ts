import { DEFAULT_SSE_REPLAY_WINDOW_POLICY } from "@tutti/shared/schemas/api";

import { formatWorkspaceSseEvent, toSingleSseLine, type WorkspaceSseEvent } from "./sse.js";

export type StoredWorkspaceSseFrame = {
  event_id: string;
  occurred_at: string;
  frame: string;
  stored_at_ms: number;
};

export type SseReplayResult =
  | {
      status: "not_requested";
      frames: [];
      replayed_event_count: 0;
    }
  | {
      status: "replayed";
      frames: StoredWorkspaceSseFrame[];
      replayed_event_count: number;
    }
  | {
      status: "missed";
      frames: [];
      replayed_event_count: 0;
      reason: "empty_buffer" | "cursor_not_found";
    };

export type SseReplaySuccessResult = Extract<SseReplayResult, { status: "replayed" }>;

export type WorkspaceSseReplayBufferOptions = {
  policy?: WorkspaceSseReplayWindowPolicy;
  now?: () => Date;
};

export type WorkspaceSseReplayWindowPolicy = {
  retention_seconds: number;
  max_events: number;
};

export class WorkspaceSseReplayBuffer {
  private readonly frames: StoredWorkspaceSseFrame[] = [];
  private readonly now: () => Date;
  readonly policy: WorkspaceSseReplayWindowPolicy;

  constructor(options: WorkspaceSseReplayBufferOptions = {}) {
    this.policy = options.policy ?? DEFAULT_SSE_REPLAY_WINDOW_POLICY;
    this.now = options.now ?? (() => new Date());
  }

  get size(): number {
    this.trim();
    return this.frames.length;
  }

  currentEventCursor(): string | null {
    this.trim();
    return this.frames.at(-1)?.event_id ?? null;
  }

  append<TPayload>(event: WorkspaceSseEvent<TPayload>): StoredWorkspaceSseFrame {
    if (event.event_type === "connection.ready") {
      throw new Error("connection.ready is connection-local and must not enter replay buffer");
    }

    const storedFrame = {
      event_id: toSingleSseLine(event.event_id),
      occurred_at: event.occurred_at,
      frame: formatWorkspaceSseEvent(event),
      stored_at_ms: this.now().getTime(),
    };

    this.frames.push(storedFrame);
    this.trim();

    return storedFrame;
  }

  replayAfter(cursor: string | null | undefined): SseReplayResult {
    this.trim();

    if (cursor === null || cursor === undefined || cursor.trim() === "") {
      return {
        status: "not_requested",
        frames: [],
        replayed_event_count: 0,
      };
    }

    if (this.frames.length === 0) {
      return {
        status: "missed",
        frames: [],
        replayed_event_count: 0,
        reason: "empty_buffer",
      };
    }

    const normalizedCursor = toSingleSseLine(cursor);
    const cursorIndex = this.frames.findIndex((frame) => frame.event_id === normalizedCursor);

    if (cursorIndex === -1) {
      return {
        status: "missed",
        frames: [],
        replayed_event_count: 0,
        reason: "cursor_not_found",
      };
    }

    const frames = this.frames.slice(cursorIndex + 1);
    return {
      status: "replayed",
      frames,
      replayed_event_count: frames.length,
    };
  }

  replayAll(): SseReplaySuccessResult {
    this.trim();
    return {
      status: "replayed",
      frames: [...this.frames],
      replayed_event_count: this.frames.length,
    };
  }

  clear(): void {
    this.frames.length = 0;
  }

  private trim(): void {
    const retentionFloorMs = this.now().getTime() - this.policy.retention_seconds * 1000;

    while (this.frames.length > 0 && (this.frames[0]?.stored_at_ms ?? 0) < retentionFloorMs) {
      this.frames.shift();
    }

    while (this.frames.length > this.policy.max_events) {
      this.frames.shift();
    }
  }
}

export class WorkspaceSseReplayBufferRegistry {
  private readonly buffers = new Map<string, WorkspaceSseReplayBuffer>();
  private readonly options: WorkspaceSseReplayBufferOptions;

  constructor(options: WorkspaceSseReplayBufferOptions = {}) {
    this.options = options;
  }

  get(workspaceKey: string): WorkspaceSseReplayBuffer {
    const existing = this.buffers.get(workspaceKey);
    if (existing !== undefined) {
      return existing;
    }

    const buffer = new WorkspaceSseReplayBuffer(this.options);
    this.buffers.set(workspaceKey, buffer);

    return buffer;
  }

  delete(workspaceKey: string): boolean {
    return this.buffers.delete(workspaceKey);
  }

  clear(): void {
    this.buffers.clear();
  }
}
