import type { HostProjectStore } from "../store/index.js";
import {
  claimDuePlatformOutboundIntent,
  initializePlatformOutboundEventCapture,
  markPlatformOutboundHandedOff,
  markPlatformOutboundRetry,
  markPlatformOutboundTerminal,
  readPlatformOutboundIntent,
  recoverInterruptedPlatformOutboundIntents,
  materializePlatformStatusOutboundIntents,
} from "./repository.js";
import type {
  HostPlatformOutboundIntentRecord,
  HostPlatformOutboundLogger,
  HostPlatformOutboundTransport,
} from "./types.js";

const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_MAX_ATTEMPTS = 8;
const MAX_BACKOFF_MS = 5 * 60 * 1_000;

export type HostPlatformOutboundRunResult =
  | { kind: "idle" }
  | { kind: "handed_off"; intent: HostPlatformOutboundIntentRecord }
  | {
      kind: "retry_wait" | "terminal";
      intent: HostPlatformOutboundIntentRecord;
      error_code: string;
    };

export class HostPlatformOutboundWorker {
  private readonly now: () => Date;
  private readonly pollIntervalMs: number;
  private readonly maxAttempts: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private current: Promise<HostPlatformOutboundRunResult> | undefined;
  private stopped = true;
  private wakeRequested = false;

  constructor(
    private readonly store: HostProjectStore,
    private readonly transport: HostPlatformOutboundTransport,
    private readonly logger: HostPlatformOutboundLogger,
    options: { now?: () => Date; pollIntervalMs?: number; maxAttempts?: number } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    initializePlatformOutboundEventCapture(this.store.db, this.now);
    const recovered = recoverInterruptedPlatformOutboundIntents(this.store.db, this.now);
    if (recovered > 0) {
      this.logger.warn(
        { stage: "platform_outbound_recovery", disposition: "retry_wait", count: recovered },
        "Interrupted platform outbound intents recovered",
      );
    }
    this.schedule(0);
  }

  wake(): void {
    if (this.stopped) {
      return;
    }
    if (this.current !== undefined) {
      this.wakeRequested = true;
      return;
    }
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
    }
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.current;
  }

  async runOnce(): Promise<HostPlatformOutboundRunResult> {
    const materialized = materializePlatformStatusOutboundIntents(this.store.db, this.now);
    for (const intent of materialized) {
      this.logger.info(
        {
          stage: "platform_outbound_materialize",
          disposition: "created",
          outbound_intent_ref: intent.intent_ref,
          event_kind: intent.event_kind,
          event_key: intent.event_key,
          subject_kind: intent.subject_kind,
          subject_ref: intent.subject_ref,
          target_kind: intent.target_kind,
          ...(intent.canonical_message_id === null
            ? {}
            : { canonical_message_ref: intent.canonical_message_id }),
        },
        "Platform outbound status intent materialized",
      );
    }
    const item = claimDuePlatformOutboundIntent(this.store.db, this.now);
    if (item === null) {
      return { kind: "idle" };
    }
    const fields = {
      outbound_intent_ref: item.intent.intent_ref,
      event_kind: item.intent.event_kind,
      event_key: item.intent.event_key,
      subject_kind: item.intent.subject_kind,
      subject_ref: item.intent.subject_ref,
      target_kind: item.intent.target_kind,
      ...(item.intent.canonical_message_id === null
        ? {}
        : { canonical_message_ref: item.intent.canonical_message_id }),
      ...(item.intent.trigger_message_id === null
        ? {}
        : { trigger_message_ref: item.intent.trigger_message_id }),
      installation_ref: item.intent.installation_ref,
      binding_ref: item.intent.binding_ref,
      attempt: item.intent.attempt_count,
    };
    this.logger.info(
      { ...fields, stage: "platform_outbound_attempt", disposition: "sending" },
      "Platform outbound handoff attempted",
    );
    try {
      const response = await this.transport.deliver(item);
      if (response.disposition.kind === "accepted" || response.disposition.kind === "duplicate") {
        markPlatformOutboundHandedOff(this.store.db, {
          intentRef: item.intent.intent_ref,
          deliveryRef: response.disposition.delivery_ref,
          now: this.now,
        });
        const updated = readPlatformOutboundIntent(
          this.store.db,
          item.intent.intent_ref,
        ) as HostPlatformOutboundIntentRecord;
        this.logger.info(
          {
            ...fields,
            stage: "platform_outbound_handoff",
            disposition: response.disposition.kind,
            delivery_ref: response.disposition.delivery_ref,
          },
          "Platform outbound intent handed off",
        );
        return { kind: "handed_off", intent: updated };
      }
      if (response.disposition.kind === "unavailable") {
        return this.markFailure(item.intent, response.disposition.reason_code, true, fields);
      }
      return this.markFailure(item.intent, response.disposition.reason_code, false, fields);
    } catch (error) {
      const code =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
          ? error.code.slice(0, 128)
          : "platform_outbound_transport_failed";
      const retryable =
        typeof error === "object" &&
        error !== null &&
        "retryable" in error &&
        error.retryable === false
          ? false
          : true;
      return this.markFailure(item.intent, code, retryable, fields);
    }
  }

  private markFailure(
    intent: HostPlatformOutboundIntentRecord,
    errorCode: string,
    retryable: boolean,
    fields: Record<string, unknown>,
  ): Extract<HostPlatformOutboundRunResult, { kind: "retry_wait" | "terminal" }> {
    const terminal = !retryable || intent.attempt_count >= this.maxAttempts;
    if (terminal) {
      markPlatformOutboundTerminal(this.store.db, {
        intentRef: intent.intent_ref,
        errorCode,
        now: this.now,
      });
    } else {
      const delay = Math.min(1_000 * 2 ** Math.max(0, intent.attempt_count - 1), MAX_BACKOFF_MS);
      markPlatformOutboundRetry(this.store.db, {
        intentRef: intent.intent_ref,
        errorCode,
        nextAttemptAt: new Date(this.now().getTime() + delay).toISOString(),
        now: this.now,
      });
    }
    const updated = readPlatformOutboundIntent(
      this.store.db,
      intent.intent_ref,
    ) as HostPlatformOutboundIntentRecord;
    const disposition = terminal ? "terminal" : "retry_wait";
    this.logger[terminal ? "error" : "warn"](
      {
        ...fields,
        stage: "platform_outbound_handoff",
        disposition,
        error_code: errorCode,
      },
      terminal
        ? "Platform outbound intent failed terminally"
        : "Platform outbound intent will retry",
    );
    return { kind: disposition, intent: updated, error_code: errorCode };
  }

  private schedule(delay: number): void {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.current = this.runOnce().finally(() => {
        this.current = undefined;
        const nextDelay = this.wakeRequested ? 0 : this.pollIntervalMs;
        this.wakeRequested = false;
        this.schedule(nextDelay);
      });
    }, delay);
    this.timer.unref?.();
  }
}
