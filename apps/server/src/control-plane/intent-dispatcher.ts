import { randomUUID } from "node:crypto";

import type { ControlPlaneIntentId } from "@tutti/shared/ids";

import { observeRuntime } from "../runtime-observation.js";

import type { HostProjectStore } from "../store/index.js";
import {
  claimControlPlaneIntent,
  listExpiredControlPlaneIntentClaims,
  listPendingControlPlaneIntents,
  markControlPlaneIntentRunning,
  releaseControlPlaneIntentClaim,
  renewControlPlaneIntentLease,
  requeueExpiredControlPlaneIntentClaim,
  settleClaimedControlPlaneIntent,
  type ControlPlaneIntent,
  type ControlPlaneIntentTerminalState,
} from "./dispatch-intents.js";

type TimerHandle = ReturnType<typeof setInterval> & { unref?: () => void };

export type IntentRuntimeTerminal = {
  state: ControlPlaneIntentTerminalState | "deferred";
  errorCode?: string;
};

export type IntentRuntimeStartResult =
  | { kind: "accepted" }
  | { kind: "busy" }
  | { kind: "not_ready"; errorCode: string; availableAt?: string }
  | { kind: "obsolete"; errorCode: string };

export type ControlPlaneIntentRuntimeHandler = (
  intent: ControlPlaneIntent,
  runtime: { terminal: (result?: IntentRuntimeTerminal) => void },
) => IntentRuntimeStartResult;

const DEFAULT_RECONCILIATION_INTERVAL_MS = 1_000;
const DEFAULT_CLAIM_LEASE_MS = 30_000;
const DEFAULT_BUSY_RETRY_MS = 0;
const DEFAULT_NOT_READY_RETRY_MS = 2_000;

export class ControlPlaneIntentDispatcher {
  private readonly store: HostProjectStore;
  private readonly now: () => Date;
  private readonly canDispatch: () => boolean;
  private readonly handler: ControlPlaneIntentRuntimeHandler;
  private readonly reconciliationIntervalMs: number;
  private readonly claimLeaseMs: number;
  private readonly busyRetryMs: number;
  private readonly notReadyRetryMs: number;
  private readonly activeClaims = new Map<
    ControlPlaneIntentId,
    { claimToken: string; leaseExpiresAt: string }
  >();
  private readonly pendingTerminals = new Map<ControlPlaneIntentId, () => void>();
  private readonly onError: ((error: unknown) => void) | undefined;
  private readonly reconcile: (() => void) | undefined;
  private timer: TimerHandle | null = null;
  private wakeScheduled = false;
  private draining = false;
  private closing = false;

  constructor(options: {
    store: HostProjectStore;
    canDispatch?: () => boolean;
    handler: ControlPlaneIntentRuntimeHandler;
    now?: () => Date;
    reconciliationIntervalMs?: number;
    claimLeaseMs?: number;
    busyRetryMs?: number;
    notReadyRetryMs?: number;
    onError?: (error: unknown) => void;
    reconcile?: () => void;
  }) {
    this.store = options.store;
    this.onError = options.onError;
    this.reconcile = options.reconcile;
    this.handler = options.handler;
    this.canDispatch = options.canDispatch ?? (() => true);
    this.now = options.now ?? (() => new Date());
    this.reconciliationIntervalMs =
      options.reconciliationIntervalMs ?? DEFAULT_RECONCILIATION_INTERVAL_MS;
    this.claimLeaseMs = options.claimLeaseMs ?? DEFAULT_CLAIM_LEASE_MS;
    this.busyRetryMs = options.busyRetryMs ?? DEFAULT_BUSY_RETRY_MS;
    this.notReadyRetryMs = options.notReadyRetryMs ?? DEFAULT_NOT_READY_RETRY_MS;
  }

  start(): void {
    if (this.closing || this.timer !== null) {
      return;
    }
    observeRuntime(() => this.reconcileExpiredClaims(), this.onError);
    this.timer = setInterval(() => {
      observeRuntime(() => {
        this.renewActiveClaims();
        this.flushPendingTerminals();
        this.reconcileExpiredClaims();
        this.wake();
      }, this.onError);
    }, this.reconciliationIntervalMs);
    this.timer.unref?.();
    this.wake();
  }

  wake(): void {
    if (this.closing || this.wakeScheduled) {
      return;
    }
    this.wakeScheduled = true;
    queueMicrotask(() => {
      this.wakeScheduled = false;
      observeRuntime(() => this.drain(), this.onError);
    });
  }

  dispose(): void {
    if (this.closing) {
      return;
    }
    this.closing = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private drain(): void {
    if (this.closing || this.draining || !this.store.db.open) {
      return;
    }
    this.draining = true;
    try {
      this.flushPendingTerminals();
      this.reconcile?.();
      if (!this.canDispatch()) return;
      for (const pending of listPendingControlPlaneIntents(this.store.db, {
        now: this.now,
      })) {
        if (this.closing) {
          return;
        }
        const claimToken = randomUUID();
        const leaseExpiresAt = this.after(this.claimLeaseMs);
        const claimed = claimControlPlaneIntent(this.store.db, {
          intentId: pending.intent_id,
          claimToken,
          leaseExpiresAt,
          now: this.now,
        });
        if (claimed === null) {
          continue;
        }

        let terminalDelivered = false;
        const terminal = (result: IntentRuntimeTerminal = { state: "completed" }) => {
          if (
            terminalDelivered ||
            this.pendingTerminals.has(claimed.intent_id) ||
            !this.store.db.open
          )
            return;
          // Keep the first terminal result and its claim until the DB acknowledges it.
          // A failed write must retry only settlement, never the model/workspace work.
          const commit = () => {
            if (!this.store.db.open) return;
            if (result.state === "deferred") {
              this.store.db
                .prepare(
                  "UPDATE control_plane_intents SET state='pending',claim_token=NULL,lease_expires_at=NULL,last_error_code='collaboration_paused',available_at=?,updated_at=? WHERE intent_id=? AND claim_token=? AND state IN ('claimed','running')",
                )
                .run(
                  this.now().toISOString(),
                  this.now().toISOString(),
                  claimed.intent_id,
                  claimToken,
                );
            } else {
              settleClaimedControlPlaneIntent(this.store.db, {
                intentId: claimed.intent_id,
                claimToken,
                state: result.state,
                ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
                now: this.now,
              });
            }
            terminalDelivered = true;
            this.pendingTerminals.delete(claimed.intent_id);
            this.activeClaims.delete(claimed.intent_id);
            this.wake();
          };
          this.activeClaims.set(claimed.intent_id, { claimToken, leaseExpiresAt });
          this.pendingTerminals.set(claimed.intent_id, commit);
          observeRuntime(commit, this.onError);
        };

        let start: IntentRuntimeStartResult;
        try {
          start = this.handler(claimed, { terminal });
        } catch (error) {
          observeRuntime(() => this.onError?.(error));
          start = { kind: "not_ready", errorCode: "dispatch_start_failed" };
        }
        if (start.kind === "accepted") {
          if (!terminalDelivered)
            this.activeClaims.set(claimed.intent_id, { claimToken, leaseExpiresAt });
          const running = markControlPlaneIntentRunning(this.store.db, {
            intentId: claimed.intent_id,
            claimToken,
            leaseExpiresAt,
            now: this.now,
          });
          if (running !== null && !terminalDelivered) {
            this.activeClaims.set(claimed.intent_id, { claimToken, leaseExpiresAt });
          }
          continue;
        }
        if (terminalDelivered || this.pendingTerminals.has(claimed.intent_id)) {
          continue;
        }
        if (start.kind === "obsolete") {
          terminal({ state: "cancelled", errorCode: start.errorCode });
          continue;
        }

        releaseControlPlaneIntentClaim(this.store.db, {
          intentId: claimed.intent_id,
          claimToken,
          availableAt:
            start.kind === "not_ready" && start.availableAt !== undefined
              ? start.availableAt
              : this.after(start.kind === "busy" ? this.busyRetryMs : this.notReadyRetryMs),
          ...(start.kind === "not_ready" ? { errorCode: start.errorCode } : {}),
          now: this.now,
        });
      }
    } finally {
      this.draining = false;
    }
  }

  private flushPendingTerminals(): void {
    for (const commit of this.pendingTerminals.values()) observeRuntime(commit, this.onError);
  }

  private renewActiveClaims(): void {
    if (this.closing || !this.store.db.open) {
      return;
    }
    for (const [intentId, active] of this.activeClaims) {
      const leaseExpiresAt = this.after(this.claimLeaseMs);
      if (
        renewControlPlaneIntentLease(this.store.db, {
          intentId,
          claimToken: active.claimToken,
          leaseExpiresAt,
          now: this.now,
        })
      ) {
        active.leaseExpiresAt = leaseExpiresAt;
      } else {
        this.activeClaims.delete(intentId);
      }
    }
  }

  private reconcileExpiredClaims(): void {
    if (this.closing || !this.store.db.open) {
      return;
    }
    for (const intent of listExpiredControlPlaneIntentClaims(this.store.db, {
      now: this.now,
    })) {
      if (
        intent.kind === "run_dispatch" ||
        intent.claim_token === undefined ||
        this.activeClaims.has(intent.intent_id) ||
        this.pendingTerminals.has(intent.intent_id)
      ) {
        continue;
      }
      requeueExpiredControlPlaneIntentClaim(this.store.db, {
        intentId: intent.intent_id,
        expectedClaimToken: intent.claim_token,
        errorCode: "stale_runtime_owner",
        now: this.now,
      });
    }
  }

  private after(milliseconds: number): string {
    return new Date(this.now().getTime() + milliseconds).toISOString();
  }
}
