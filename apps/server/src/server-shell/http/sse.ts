import { redactText, redactValue } from "@tutti/shared/utils";
import type { QueryInvalidationHint, WorkspaceSseEventType } from "@tutti/shared/schemas/api";

export type WorkspaceSseEvent<TPayload> = {
  event_id: string;
  event_type: WorkspaceSseEventType;
  occurred_at: string;
  payload: TPayload;
  invalidates?: QueryInvalidationHint[];
};

export function toSingleSseLine(value: string): string {
  return redactText(value).replace(/[\r\n]+/gu, " ");
}

export function formatWorkspaceSseEvent<TPayload>(event: WorkspaceSseEvent<TPayload>): string {
  const redactedEvent = redactValue(event);
  const data = JSON.stringify(redactedEvent);

  if (data === undefined) {
    throw new Error("SSE event data must be JSON serializable");
  }

  return [
    `id: ${toSingleSseLine(event.event_id)}`,
    `event: ${toSingleSseLine(event.event_type)}`,
    `data: ${data}`,
    "",
    "",
  ].join("\n");
}

export function formatSseComment(comment: string): string {
  return `: ${toSingleSseLine(comment)}\n\n`;
}
