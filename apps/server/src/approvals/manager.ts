import type { ApprovalRequestId, IdempotencyKey } from "@tutti/shared/ids";
import type {
  ActiveApprovalProjection,
  ApprovalChangedEventPayload,
  ApprovalRequestProjection,
  DecideApprovalDisposition,
  DecideApprovalPayload,
  DecideApprovalResult,
} from "@tutti/shared/schemas/api";

import type {
  CodexAppServerJsonRpcError,
  CodexAppServerJsonRpcServerRequest,
} from "../providers/openai/app-server/json-rpc.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";

import {
  buildApprovalProjection,
  type ApprovalDecisionRuntime,
  type ApprovalProjectionContext,
  type ApprovalAppServerResponse,
} from "./projections.js";

export type ApprovalDecisionActor = {
  account_ref: string;
  display_name: string;
};

export type ApprovalRequestManagerOptions = {
  events?: WorkspaceEventBus;
  now?: () => Date;
  resolvedTtlMs?: number;
  onPending?: (request: ApprovalRequestProjection) => void;
};

export type AwaitApprovalInput = {
  request: CodexAppServerJsonRpcServerRequest;
  context?: Partial<Omit<ApprovalProjectionContext, "requestedAt">>;
  timeoutMs: number;
};

export type DecideApprovalInput = {
  approvalId: ApprovalRequestId;
  payload: DecideApprovalPayload;
  commandId?: IdempotencyKey;
  actor?: ApprovalDecisionActor;
};

type PendingApproval = {
  projection: ActiveApprovalProjection & { state: "pending" };
  decisions: Map<string, ApprovalDecisionRuntime>;
  resolve: (value: ApprovalAppServerResponse) => void;
  timer: NodeJS.Timeout;
};

const DEFAULT_RESOLVED_TTL_MS = 3000;

function approvalInvalidates() {
  return [
    { kind: "approval" as const },
    { kind: "execution_status" as const },
    { kind: "bootstrap" as const },
  ];
}

function timeoutError(): CodexAppServerJsonRpcError {
  return {
    code: "approval_timeout",
    message: "Approval request timed out.",
  };
}

function cancelledError(): CodexAppServerJsonRpcError {
  return {
    code: "approval_cancelled",
    message: "Approval request was cancelled.",
  };
}

export class ApprovalRequestManager {
  private readonly events: WorkspaceEventBus | undefined;
  private readonly now: () => Date;
  private readonly resolvedTtlMs: number;
  private readonly onPending: ApprovalRequestManagerOptions["onPending"];
  private active: PendingApproval | null = null;
  private resolved: (ActiveApprovalProjection & { state: "resolved" }) | null = null;
  private resolvedTimer: NodeJS.Timeout | undefined;

  constructor(options: ApprovalRequestManagerOptions = {}) {
    this.events = options.events;
    this.now = options.now ?? (() => new Date());
    this.resolvedTtlMs = options.resolvedTtlMs ?? DEFAULT_RESOLVED_TTL_MS;
    this.onPending = options.onPending;
  }

  getActiveApproval(): ActiveApprovalProjection {
    if (this.active !== null) {
      return this.active.projection;
    }
    if (this.resolved !== null) {
      return this.resolved;
    }

    return { state: "none" };
  }

  async awaitApproval(input: AwaitApprovalInput): Promise<ApprovalAppServerResponse> {
    if (this.active !== null) {
      return {
        kind: "error",
        error: {
          code: "approval_already_pending",
          message: "Another approval request is already pending.",
        },
      };
    }

    this.clearResolved(false);
    const requestedAt = this.now();
    const expiresAt = new Date(requestedAt.getTime() + input.timeoutMs);
    const build = buildApprovalProjection(input.request, {
      ...input.context,
      requestedAt: requestedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });
    if (build === null) {
      return {
        kind: "error",
        error: {
          code: "unsupported_approval_request",
          message: `Unsupported approval request: ${input.request.method}`,
        },
      };
    }

    return await new Promise<ApprovalAppServerResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (this.active?.projection.request.approval_id !== build.request.approval_id) {
          return;
        }

        this.resolveActive({
          decisionId: "timeout",
          label: "Timed out",
          outcome: "expired",
          response: { kind: "error", error: timeoutError() },
        });
      }, input.timeoutMs);

      this.active = {
        projection: {
          state: "pending",
          request: build.request,
        },
        decisions: build.decisions,
        resolve,
        timer,
      };
      try {
        this.onPending?.(build.request);
      } catch {
        // Approval correctness and the app-server response must not depend on outbound notice
        // capture. The platform worker records bounded diagnostics after successful capture.
      }
      this.publish(this.active.projection);
    });
  }

  decide(input: DecideApprovalInput): {
    disposition: DecideApprovalDisposition;
    result?: DecideApprovalResult;
  } {
    const active = this.active;
    if (active === null || active.projection.request.approval_id !== input.approvalId) {
      return {
        disposition: { kind: "stale_approval" },
        result: { approval: this.getActiveApproval() },
      };
    }

    const decision = active.decisions.get(input.payload.decision_id);
    if (decision === undefined) {
      return {
        disposition: { kind: "decision_unavailable" },
        result: { approval: active.projection },
      };
    }

    this.resolveActive(decision, input.actor);
    return {
      disposition: { kind: "accepted" },
      result: { approval: this.getActiveApproval() },
    };
  }

  clearPending(
    response: ApprovalAppServerResponse = { kind: "error", error: cancelledError() },
  ): void {
    const active = this.active;
    if (active === null) {
      return;
    }

    clearTimeout(active.timer);
    this.active = null;
    active.resolve(response);
    this.publish(this.getActiveApproval());
  }

  dispose(): void {
    this.clearPending();
    this.clearResolved(false);
  }

  private resolveActive(decision: ApprovalDecisionRuntime, actor?: ApprovalDecisionActor): void {
    const active = this.active;
    if (active === null) {
      return;
    }

    clearTimeout(active.timer);
    this.active = null;
    this.resolved = {
      state: "resolved",
      request: active.projection.request,
      resolution: {
        decision_id: decision.decisionId,
        label: decision.label,
        outcome: decision.outcome,
        decided_at: this.now().toISOString(),
        ...(actor === undefined ? {} : { decided_by: actor }),
      },
    };
    active.resolve(decision.response);
    this.publish(this.resolved);

    this.clearResolvedAfterTtl();
  }

  private clearResolvedAfterTtl(): void {
    if (this.resolvedTimer !== undefined) {
      clearTimeout(this.resolvedTimer);
    }
    this.resolvedTimer = setTimeout(() => {
      this.clearResolved(true);
    }, this.resolvedTtlMs);
  }

  private clearResolved(publish: boolean): void {
    if (this.resolvedTimer !== undefined) {
      clearTimeout(this.resolvedTimer);
      this.resolvedTimer = undefined;
    }
    if (this.resolved === null) {
      return;
    }

    this.resolved = null;
    if (publish) {
      this.publish(this.getActiveApproval());
    }
  }

  private publish(approval: ActiveApprovalProjection): void {
    this.events?.publish<ApprovalChangedEventPayload>({
      event_type: "approval.changed",
      payload: { approval },
      invalidates: approvalInvalidates(),
    });
  }
}
