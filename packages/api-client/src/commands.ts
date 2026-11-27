import { createIdempotencyKey, type IdempotencyKey } from "@tutti/shared/ids";
import type { CommandEnvelope } from "@tutti/shared/schemas/api";

export type CreateCommandEnvelopeOptions = {
  commandId?: IdempotencyKey;
  command_id?: IdempotencyKey;
  issuedAt?: Date | string;
  issued_at?: Date | string;
  now?: () => Date;
};

function issuedAtString(input: Date | string): string {
  return input instanceof Date ? input.toISOString() : input;
}

export function createCommandEnvelope<TPayload>(
  payload: TPayload,
  options: CreateCommandEnvelopeOptions | (() => Date) = {},
): CommandEnvelope<TPayload> {
  const normalized: CreateCommandEnvelopeOptions =
    typeof options === "function" ? { now: options } : options;
  const issuedAt = normalized.issuedAt ?? normalized.issued_at ?? normalized.now?.() ?? new Date();

  return {
    command_id: normalized.commandId ?? normalized.command_id ?? createIdempotencyKey(),
    issued_at: issuedAtString(issuedAt),
    payload,
  };
}
