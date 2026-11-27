import {
  DEFAULT_SSE_REPLAY_WINDOW_POLICY,
  type ConnectionReadyEventPayload,
  type QueryInvalidationHint,
  type QueryInvalidateEventPayload,
  type WorkspaceSseEventType,
} from "@tutti/shared/schemas/api";

import {
  WorkspaceSseReplayBuffer,
  type SseReplayResult,
  type WorkspaceSseReplayWindowPolicy,
} from "./sse-replay-buffer.js";
import { formatWorkspaceSseEvent, toSingleSseLine, type WorkspaceSseEvent } from "./sse.js";

export type WorkspaceSseSubscriber = (frame: string) => void;

export type WorkspaceEventBusOptions = {
  now?: () => Date;
  initialCursor?: string;
  retryAfterMs?: number;
  replayWindowPolicy?: WorkspaceSseReplayWindowPolicy;
  createEventId?: () => string;
};

export type PublishWorkspaceEventInput<TPayload> = {
  event_type: Exclude<WorkspaceSseEventType, "connection.ready">;
  payload: TPayload;
  invalidates?: QueryInvalidationHint[];
};

export type ConnectionReadyFrameOptions = {
  requestedCursor?: string;
  replay: SseReplayResult;
};

const DEFAULT_RETRY_AFTER_MS = 3000;

export class WorkspaceEventBus {
  readonly replayWindowPolicy: WorkspaceSseReplayWindowPolicy;
  readonly retryAfterMs: number;

  private readonly replayBuffer: WorkspaceSseReplayBuffer;
  private readonly observers = new Set<(event: WorkspaceSseEvent<unknown>) => void>();
  private readonly subscribers = new Set<WorkspaceSseSubscriber>();
  private readonly now: () => Date;
  private readonly initialCursor: string;
  private readonly createEventId: () => string;
  private nextEventSequence = 0;

  constructor(options: WorkspaceEventBusOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.initialCursor = options.initialCursor ?? "workspace_sse_cursor_0";
    this.retryAfterMs = options.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS;
    this.replayWindowPolicy = options.replayWindowPolicy ?? DEFAULT_SSE_REPLAY_WINDOW_POLICY;
    this.replayBuffer = new WorkspaceSseReplayBuffer({
      policy: this.replayWindowPolicy,
      now: this.now,
    });
    this.createEventId =
      options.createEventId ??
      (() => {
        this.nextEventSequence += 1;
        return `workspace_sse_${this.nextEventSequence}`;
      });
  }

  currentEventCursor(): string {
    return this.replayBuffer.currentEventCursor() ?? this.initialCursor;
  }

  replayAfter(cursor: string | null | undefined): SseReplayResult {
    if (cursor === null || cursor === undefined || cursor.trim() === "") {
      return this.replayBuffer.replayAfter(cursor);
    }

    if (toSingleSseLine(cursor) === this.initialCursor) {
      return this.replayBuffer.replayAll();
    }

    return this.replayBuffer.replayAfter(cursor);
  }

  subscribe(subscriber: WorkspaceSseSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  observe(observer: (event: WorkspaceSseEvent<unknown>) => void): () => void {
    this.observers.add(observer);
    return () => { this.observers.delete(observer); };
  }

  publish<TPayload>(input: PublishWorkspaceEventInput<TPayload>): WorkspaceSseEvent<TPayload> {
    const event: WorkspaceSseEvent<TPayload> = {
      event_id: this.createEventId(),
      event_type: input.event_type,
      occurred_at: this.now().toISOString(),
      payload: input.payload,
      ...(input.invalidates === undefined ? {} : { invalidates: input.invalidates }),
    };
    const stored = this.replayBuffer.append(event);
    for (const observer of this.observers) { try { observer(event); } catch { /* Optional delivery never blocks execution. */ } }

    for (const subscriber of this.subscribers) {
      try {
        subscriber(stored.frame);
      } catch {
        // A disconnected browser cannot fail a committed mutation or block peers.
        // The frame is already in the replay buffer for a reconnecting client.
        this.subscribers.delete(subscriber);
      }
    }

    return event;
  }

  formatConnectionReadyFrame(options: ConnectionReadyFrameOptions): string {
    const replay: ConnectionReadyEventPayload["replay"] = {
      status: options.replay.status,
      replayed_event_count: options.replay.replayed_event_count,
      ...(options.requestedCursor === undefined
        ? {}
        : { requested_cursor: options.requestedCursor }),
    };
    const payload: ConnectionReadyEventPayload = {
      server_time: this.now().toISOString(),
      current_event_cursor: this.currentEventCursor(),
      replay,
      retry_after_ms: this.retryAfterMs,
      replay_window: DEFAULT_SSE_REPLAY_WINDOW_POLICY,
    };

    return formatWorkspaceSseEvent({
      event_id: this.currentEventCursor(),
      event_type: "connection.ready",
      occurred_at: payload.server_time,
      payload,
    });
  }

  formatReplayMissFrame(message?: string): string {
    const payload: QueryInvalidateEventPayload = {
      reason: "replay_missed",
      ...(message === undefined ? {} : { message }),
    };

    return formatWorkspaceSseEvent({
      event_id: this.currentEventCursor(),
      event_type: "query.invalidate",
      occurred_at: this.now().toISOString(),
      payload,
      invalidates: [{ kind: "all" }],
    });
  }
}
