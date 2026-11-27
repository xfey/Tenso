import type {
  ConnectionReadyEventPayload,
  QueryInvalidationHint,
  RelayInvalidationHint,
  RelaySseEventType,
  WorkspaceSseEventType,
} from "@tutti/shared/schemas/api";

import type { RelaySseEvent, WorkspaceSseEvent } from "./types.js";
import { appendQueryParams } from "./url.js";

export const WORKSPACE_SSE_EVENT_TYPES = [
  "connection.ready",
  "message.created",
  "scratchpad.updated",
  "worklist.changed",
  "task.updated",
  "task_detail.updated",
  "clarification.changed",
  "approval.changed",
  "activity.event",
  "execution_status.changed",
  "provider_config.changed",
  "workspace.recovered",
  "query.invalidate",
] as const satisfies readonly WorkspaceSseEventType[];

export const RELAY_SSE_EVENT_TYPES = [
  "connection.ready",
  "query.invalidate",
] as const satisfies readonly RelaySseEventType[];

export type EventsConnectionStatus = "connecting" | "open" | "reconnecting" | "stale" | "closed";
export type WorkspaceEventsConnectionStatus = EventsConnectionStatus;
export type RelayEventsConnectionStatus = EventsConnectionStatus;

export type EventSourceMessageEvent = {
  data?: string;
  lastEventId?: string;
  type?: string;
};

export type EventSourceLike = {
  close: () => void;
  addEventListener: (type: string, listener: (event: EventSourceMessageEvent) => void) => void;
  removeEventListener?: (type: string, listener: (event: EventSourceMessageEvent) => void) => void;
  onopen?: ((event: unknown) => void) | null;
  onerror?: ((event: unknown) => void) | null;
};

export type EventSourceConstructor = new (
  url: string,
  eventSourceInitDict?: { withCredentials?: boolean },
) => EventSourceLike;

export type EventsClientError =
  | { kind: "event_source_unavailable"; error: unknown }
  | { kind: "event_source_error"; error: unknown }
  | { kind: "parse_error"; error: unknown; raw_data?: string }
  | { kind: "heartbeat_timeout" };
export type WorkspaceEventsClientError = EventsClientError;
export type RelayEventsClientError = EventsClientError;

type ServerSseEvent<TEventType extends string, TInvalidation> = {
  event_id: string;
  event_type: TEventType;
  payload: unknown;
  invalidates?: TInvalidation[];
};

type ConnectServerEventsOptions<
  TEvent extends ServerSseEvent<TEventType, TInvalidation>,
  TEventType extends string,
  TInvalidation,
> = {
  url: string;
  after?: string;
  eventSource?: EventSourceConstructor;
  withCredentials?: boolean;
  heartbeatTimeoutMs?: number;
  reconnectDelaysMs?: readonly number[];
  reconnectJitterRatio?: number;
  reconnectResetAfterMs?: number;
  random?: () => number;
  isOnline?: () => boolean;
  eventTypes?: readonly TEventType[];
  onStatusChange?: (status: EventsConnectionStatus) => void;
  onEvent?: (event: TEvent) => void;
  onReady?: (event: TEvent & { payload: ConnectionReadyEventPayload }) => void;
  onInvalidate?: (invalidates: TInvalidation[], event: TEvent) => void;
  onError?: (error: EventsClientError) => void;
};

export type ConnectWorkspaceEventsOptions = ConnectServerEventsOptions<
  WorkspaceSseEvent,
  WorkspaceSseEventType,
  QueryInvalidationHint
>;
export type ConnectRelayEventsOptions = ConnectServerEventsOptions<
  RelaySseEvent,
  RelaySseEventType,
  RelayInvalidationHint
>;

export type EventsConnection = {
  readonly url: string;
  readonly source: EventSourceLike;
  close: () => void;
  retryNow: () => void;
  currentCursor: () => string | undefined;
  status: () => EventsConnectionStatus;
};
export type WorkspaceEventsConnection = EventsConnection;
export type RelayEventsConnection = EventsConnection;

function readDefaultEventSource(): EventSourceConstructor {
  const eventSource = (globalThis as { EventSource?: EventSourceConstructor }).EventSource;
  if (eventSource === undefined) {
    throw new Error("No EventSource implementation is available");
  }

  return eventSource;
}

function parseSseEvent<TEvent>(data: string | undefined): TEvent {
  if (data === undefined) {
    throw new Error("SSE event data is missing");
  }

  return JSON.parse(data) as TEvent;
}

function isConnectionReadyEvent<
  TEvent extends ServerSseEvent<TEventType, TInvalidation>,
  TEventType extends string,
  TInvalidation,
>(event: TEvent): event is TEvent & { payload: ConnectionReadyEventPayload } {
  return event.event_type === "connection.ready";
}

function serverEventsUrl(url: string, after?: string): string {
  return appendQueryParams(url, after === undefined ? undefined : { after });
}

const DEFAULT_RECONNECT_DELAYS_MS = [3_000, 10_000, 30_000, 60_000] as const;
const DEFAULT_RECONNECT_JITTER_RATIO = 0.2;
const DEFAULT_RECONNECT_RESET_AFTER_MS = 30_000;

type BrowserEventTargetLike = {
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

function browserIsOnline(): boolean {
  const navigator = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
  return navigator?.onLine !== false;
}

function reconnectDelay(options: {
  attempt: number;
  delaysMs: readonly number[];
  jitterRatio: number;
  random: () => number;
}): number {
  const baseDelay =
    options.delaysMs[Math.min(options.attempt, options.delaysMs.length - 1)] ?? 60_000;
  const jitter = baseDelay * options.jitterRatio * (options.random() * 2 - 1);
  return Math.max(0, Math.round(baseDelay + jitter));
}

export function workspaceEventsUrl(url: string, after?: string): string {
  return serverEventsUrl(url, after);
}

export function relayEventsUrl(url: string, after?: string): string {
  return serverEventsUrl(url, after);
}

function connectServerEvents<
  TEvent extends ServerSseEvent<TEventType, TInvalidation>,
  TEventType extends string,
  TInvalidation,
>(
  options: ConnectServerEventsOptions<TEvent, TEventType, TInvalidation> & {
    eventTypes: readonly TEventType[];
  },
): EventsConnection {
  const url = serverEventsUrl(options.url, options.after);
  let status: EventsConnectionStatus = "connecting";
  let currentCursor: string | undefined;
  let closed = false;
  let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectResetTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempt = 0;
  let source!: EventSourceLike;
  let currentUrl = url;
  let connecting = false;
  const reconnectDelaysMs = options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS;
  const reconnectJitterRatio = options.reconnectJitterRatio ?? DEFAULT_RECONNECT_JITTER_RATIO;
  const reconnectResetAfterMs = options.reconnectResetAfterMs ?? DEFAULT_RECONNECT_RESET_AFTER_MS;
  const random = options.random ?? Math.random;
  const isOnline = options.isOnline ?? browserIsOnline;

  const updateStatus = (nextStatus: EventsConnectionStatus) => {
    if (status !== nextStatus) {
      status = nextStatus;
      options.onStatusChange?.(nextStatus);
    }
  };

  const clearHeartbeat = () => {
    if (heartbeatTimer !== undefined) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = undefined;
    }
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const clearReconnectResetTimer = () => {
    if (reconnectResetTimer !== undefined) {
      clearTimeout(reconnectResetTimer);
      reconnectResetTimer = undefined;
    }
  };

  const armHeartbeat = () => {
    clearHeartbeat();
    if (options.heartbeatTimeoutMs === undefined || closed) {
      return;
    }

    heartbeatTimer = setTimeout(() => {
      if (closed) {
        return;
      }
      updateStatus("stale");
      options.onError?.({ kind: "heartbeat_timeout" });
      detachSource(source);
      connecting = false;
      scheduleReconnect(true);
    }, options.heartbeatTimeoutMs);
  };

  const listenersBySource = new Map<
    EventSourceLike,
    Map<string, (event: EventSourceMessageEvent) => void>
  >();
  const handleEvent = (messageEvent: EventSourceMessageEvent) => {
    armHeartbeat();

    let event: TEvent;
    try {
      event = parseSseEvent<TEvent>(messageEvent.data);
    } catch (error) {
      options.onError?.({
        kind: "parse_error",
        error,
        ...(messageEvent.data === undefined ? {} : { raw_data: messageEvent.data }),
      });
      return;
    }

    currentCursor = event.event_id || messageEvent.lastEventId;
    options.onEvent?.(event);
    if (isConnectionReadyEvent(event)) {
      currentCursor = event.payload.current_event_cursor;
      options.onReady?.(event);
    }
    if (event.invalidates !== undefined) {
      options.onInvalidate?.(event.invalidates, event);
    }
  };

  function detachSource(detachedSource: EventSourceLike): void {
    const listeners = listenersBySource.get(detachedSource);
    if (listeners !== undefined) {
      for (const [eventType, listener] of listeners) {
        detachedSource.removeEventListener?.(eventType, listener);
      }
      listenersBySource.delete(detachedSource);
    }
    detachedSource.onopen = null;
    detachedSource.onerror = null;
    detachedSource.close();
    clearHeartbeat();
    clearReconnectResetTimer();
  }

  function scheduleReconnect(preserveStatus = false): void {
    if (closed || reconnectTimer !== undefined) {
      return;
    }
    if (!preserveStatus) {
      updateStatus("reconnecting");
    }
    if (!isOnline()) {
      return;
    }

    const delay = reconnectDelay({
      attempt: reconnectAttempt,
      delaysMs: reconnectDelaysMs,
      jitterRatio: reconnectJitterRatio,
      random,
    });
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      openSource(false);
    }, delay);
  }

  function openSource(initial: boolean): void {
    if (closed || connecting) {
      return;
    }
    if (!initial && !isOnline()) {
      updateStatus("reconnecting");
      return;
    }

    connecting = true;
    currentUrl = serverEventsUrl(options.url, currentCursor ?? options.after);
    let nextSource: EventSourceLike;
    try {
      const EventSourceCtor = options.eventSource ?? readDefaultEventSource();
      nextSource = new EventSourceCtor(currentUrl, {
        withCredentials: options.withCredentials ?? true,
      });
    } catch (error) {
      connecting = false;
      options.onError?.({ kind: "event_source_unavailable", error });
      if (initial) {
        throw error;
      }
      scheduleReconnect();
      return;
    }

    source = nextSource;
    const listeners = new Map<string, (event: EventSourceMessageEvent) => void>();
    listenersBySource.set(nextSource, listeners);
    for (const eventType of options.eventTypes) {
      const listener = handleEvent;
      listeners.set(eventType, listener);
      nextSource.addEventListener(eventType, listener);
    }

    nextSource.onopen = () => {
      if (closed || source !== nextSource) {
        return;
      }
      connecting = false;
      armHeartbeat();
      updateStatus("open");
      clearReconnectResetTimer();
      reconnectResetTimer = setTimeout(() => {
        reconnectResetTimer = undefined;
        reconnectAttempt = 0;
      }, reconnectResetAfterMs);
    };
    nextSource.onerror = (event) => {
      if (closed || source !== nextSource) {
        return;
      }

      options.onError?.({ kind: "event_source_error", error: event });
      detachSource(nextSource);
      connecting = false;
      scheduleReconnect();
    };
  }

  const retryNow = () => {
    if (closed || status === "open" || connecting) {
      return;
    }
    clearReconnectTimer();
    openSource(false);
  };

  const windowTarget = globalThis as BrowserEventTargetLike;
  const documentTarget = (
    globalThis as { document?: BrowserEventTargetLike & { visibilityState?: string } }
  ).document;
  const handleOnlineOrFocus = () => retryNow();
  const handleVisibilityChange = () => {
    if (documentTarget?.visibilityState !== "hidden") {
      retryNow();
    }
  };
  windowTarget.addEventListener?.("online", handleOnlineOrFocus);
  windowTarget.addEventListener?.("focus", handleOnlineOrFocus);
  documentTarget?.addEventListener?.("visibilitychange", handleVisibilityChange);

  try {
    openSource(true);
  } catch (error) {
    windowTarget.removeEventListener?.("online", handleOnlineOrFocus);
    windowTarget.removeEventListener?.("focus", handleOnlineOrFocus);
    documentTarget?.removeEventListener?.("visibilitychange", handleVisibilityChange);
    throw error;
  }

  return {
    get url() {
      return currentUrl;
    },
    get source() {
      return source;
    },
    close: () => {
      if (closed) {
        return;
      }
      closed = true;
      clearHeartbeat();
      clearReconnectTimer();
      clearReconnectResetTimer();
      detachSource(source);
      windowTarget.removeEventListener?.("online", handleOnlineOrFocus);
      windowTarget.removeEventListener?.("focus", handleOnlineOrFocus);
      documentTarget?.removeEventListener?.("visibilitychange", handleVisibilityChange);
      updateStatus("closed");
    },
    retryNow,
    currentCursor: () => currentCursor,
    status: () => status,
  };
}

export function connectWorkspaceEvents(
  options: ConnectWorkspaceEventsOptions,
): WorkspaceEventsConnection {
  return connectServerEvents({
    ...options,
    eventTypes: options.eventTypes ?? WORKSPACE_SSE_EVENT_TYPES,
  });
}

export function connectRelayEvents(options: ConnectRelayEventsOptions): RelayEventsConnection {
  return connectServerEvents({
    ...options,
    eventTypes: options.eventTypes ?? RELAY_SSE_EVENT_TYPES,
  });
}
