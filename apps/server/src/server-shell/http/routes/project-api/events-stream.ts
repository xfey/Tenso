import type { FastifyReply, FastifyRequest } from "fastify";

import { formatSseComment } from "../../sse.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";

import { headerToString } from "./headers.js";
import type { GetEventsRequest } from "./schemas.js";

const SSE_HEARTBEAT_INTERVAL_MS = 20_000;

function readRequestedEventCursor(
  request: FastifyRequest<{ Querystring: GetEventsRequest }>,
): string | undefined {
  const lastEventId = headerToString(request.headers["last-event-id"]);
  if (lastEventId !== undefined && lastEventId.trim() !== "") {
    return lastEventId;
  }

  return request.query.after;
}

export function openWorkspaceEventStream(options: {
  request: FastifyRequest<{ Querystring: GetEventsRequest }>;
  reply: FastifyReply;
  events: WorkspaceEventBus;
}): void {
  const requestedCursor = readRequestedEventCursor(options.request);
  const replay = options.events.replayAfter(requestedCursor);
  options.reply.hijack();
  const raw = options.reply.raw;

  raw.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  raw.write(`retry: ${options.events.retryAfterMs}\n\n`);

  if (replay.status === "missed") {
    raw.write(
      options.events.formatReplayMissFrame(
        "SSE replay window was missed; refresh workspace state.",
      ),
    );
  }
  for (const frame of replay.frames) {
    raw.write(frame.frame);
  }
  raw.write(
    options.events.formatConnectionReadyFrame({
      replay,
      ...(requestedCursor === undefined ? {} : { requestedCursor }),
    }),
  );

  const writeLiveFrame = (frame: string) => {
    if (!raw.destroyed && !raw.writableEnded) {
      try {
        raw.write(frame);
      } catch {
        cleanup();
        raw.destroy();
      }
    }
  };
  const unsubscribe = options.events.subscribe(writeLiveFrame);
  const heartbeat = setInterval(() => {
    writeLiveFrame(formatSseComment("ping"));
  }, SSE_HEARTBEAT_INTERVAL_MS);
  heartbeat.unref?.();
  let closed = false;
  const cleanup = () => {
    if (closed) {
      return;
    }

    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  };
  raw.on("close", cleanup);
  raw.on("error", cleanup);
}
