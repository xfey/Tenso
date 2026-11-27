import type { IdempotencyKey, MessageId } from "@tutti/shared/ids";
import type { MessageProjection } from "@tutti/shared/schemas/api";
import type { PlatformOutboundHandoffResponse } from "@tutti/shared/schemas/internal";
import type { PlatformOutboundContent } from "@tutti/shared/schemas/internal";

export type HostPlatformOutboundIntentDisposition =
  | "pending"
  | "sending"
  | "retry_wait"
  | "handed_off"
  | "terminal";

export type HostPlatformOutboundEventKind =
  | "chat_response"
  | "needs_input"
  | "task_completed"
  | "task_failed";

export type HostPlatformOutboundSubjectKind =
  | "message"
  | "clarification_round"
  | "approval_request"
  | "task_result";

export type HostPlatformOutboundIntentRecord = {
  intent_ref: IdempotencyKey;
  platform: "feishu";
  installation_ref: string;
  binding_ref: string;
  event_kind: HostPlatformOutboundEventKind;
  event_key: string;
  subject_kind: HostPlatformOutboundSubjectKind;
  subject_ref: string;
  target_kind: "project" | "work";
  trigger_message_id: MessageId | null;
  canonical_message_id: MessageId | null;
  content_text: string | null;
  content_json: string | null;
  text_delivery_version?: 1 | null;
  disposition: HostPlatformOutboundIntentDisposition;
  attempt_count: number;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  delivery_ref: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
  handed_off_at: string | null;
};

export type HostPlatformOutboundWorkItem = {
  intent: HostPlatformOutboundIntentRecord;
  content: PlatformOutboundContent;
};

export type HostPlatformOutboundTransport = {
  deliver(item: HostPlatformOutboundWorkItem): Promise<PlatformOutboundHandoffResponse>;
};

export type HostPlatformOutboundLogger = {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
};

export type HostPlatformOutboundAgentResponseInput = {
  triggerMessage: MessageProjection;
  responseMessage: MessageProjection;
};
