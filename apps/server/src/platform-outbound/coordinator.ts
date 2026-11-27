import { createHash } from "node:crypto";

import type { ApprovalRequestProjection, MessageProjection } from "@tutti/shared/schemas/api";
import type { PlatformOutboundApprovalRequestContent } from "@tutti/shared/schemas/internal";

import type { SqliteDatabase } from "../store/index.js";
import type { HostProjectStore } from "../store/index.js";
import { createPlatformOutboundIntent, createPlatformStatusOutboundIntent } from "./repository.js";
import type { HostPlatformOutboundLogger } from "./types.js";
import type { HostPlatformOutboundWorker } from "./worker.js";

export class HostPlatformOutboundCoordinator {
  constructor(
    private readonly store: HostProjectStore,
    private readonly worker: HostPlatformOutboundWorker,
    private readonly logger: HostPlatformOutboundLogger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  captureAgentResponse(
    tx: SqliteDatabase,
    input: { triggerMessage: MessageProjection; responseMessage: MessageProjection },
  ): (() => void) | undefined {
    const result = createPlatformOutboundIntent(tx, {
      triggerMessageId: input.triggerMessage.id,
      canonicalMessageId: input.responseMessage.id,
      now: this.now,
    });
    if (result === null) {
      return undefined;
    }
    return () => {
      try {
        this.logger.info(
          {
            stage: "platform_outbound_capture",
            disposition: result.created ? "created" : "duplicate",
            outbound_intent_ref: result.intent.intent_ref,
            canonical_message_ref: result.intent.canonical_message_id,
            trigger_message_ref: result.intent.trigger_message_id,
            installation_ref: result.intent.installation_ref,
            binding_ref: result.intent.binding_ref,
          },
          result.created
            ? "Platform outbound intent created"
            : "Platform outbound intent already exists",
        );
      } catch {
        // The committed canonical response and durable intent remain authoritative even when the
        // machine-local log cannot be appended. The polling worker still guarantees handoff.
      }
      this.worker.wake();
    };
  }

  captureApprovalRequest(request: ApprovalRequestProjection): void {
    const bounded = (value: string, maximum: number): string =>
      [...value.trim()].slice(0, maximum).join("");
    const title = bounded(request.title, 512);
    const summary = bounded(request.summary, 4_000);
    const reason = request.reason === undefined ? undefined : bounded(request.reason, 2_000);
    const decisions = request.decisions.slice(0, 8).map((decision) => ({
      decision_id: bounded(decision.decision_id, 256),
      kind: decision.kind,
      label: bounded(decision.label, 256),
      tone: decision.tone,
    }));
    const revisionSource = JSON.stringify({
      approval_id: request.approval_id,
      title,
      summary,
      reason,
      requested_at: request.requested_at,
      expires_at: request.expires_at,
      decisions,
    });
    const cardRevision = `cardrev_${createHash("sha256")
      .update(revisionSource, "utf8")
      .digest("hex")
      .slice(0, 32)}`;
    const content: PlatformOutboundApprovalRequestContent = {
      kind: "approval_request",
      approval_id: request.approval_id,
      card_revision: cardRevision,
      title,
      summary,
      ...(reason === undefined ? {} : { reason }),
      requested_at: request.requested_at,
      ...(request.expires_at === undefined ? {} : { expires_at: request.expires_at }),
      decisions,
    };
    const eventKey = `approval_request:${request.approval_id}:opened`;
    let result: ReturnType<typeof createPlatformStatusOutboundIntent>;
    try {
      result = this.store.db.transaction(() =>
        createPlatformStatusOutboundIntent(this.store.db, {
          eventKind: "needs_input",
          eventKey,
          subjectKind: "approval_request",
          subjectRef: request.approval_id,
          targetKind: "project",
          content,
          now: this.now,
        }),
      )();
    } catch {
      try {
        this.logger.warn(
          {
            stage: "platform_outbound_capture",
            disposition: "failed",
            event_kind: "needs_input",
            event_key: eventKey,
            subject_kind: "approval_request",
            subject_ref: request.approval_id,
            target_kind: "project",
            error_code: "approval_outbound_capture_failed",
          },
          "Platform outbound approval intent capture failed",
        );
      } catch {
        // Approval correctness remains independent from both capture and logging failures.
      }
      return;
    }
    if (result === null) {
      return;
    }
    try {
      this.logger.info(
        {
          stage: "platform_outbound_capture",
          disposition: result.created ? "created" : "duplicate",
          outbound_intent_ref: result.intent.intent_ref,
          event_kind: result.intent.event_kind,
          event_key: result.intent.event_key,
          subject_kind: result.intent.subject_kind,
          subject_ref: result.intent.subject_ref,
          target_kind: result.intent.target_kind,
          installation_ref: result.intent.installation_ref,
          binding_ref: result.intent.binding_ref,
        },
        result.created
          ? "Platform outbound approval intent created"
          : "Platform outbound approval intent already exists",
      );
    } catch {
      // The pending approval and durable intent remain authoritative when logging fails.
    }
    this.worker.wake();
  }

  start(): void {
    this.worker.start();
  }

  stop(): Promise<void> {
    return this.worker.stop();
  }
}
