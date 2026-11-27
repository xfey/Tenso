import type { ActivityRef } from "@tutti/shared/ids";
import type {
  RefreshScratchpadDisposition,
  RefreshScratchpadResult,
} from "@tutti/shared/schemas/api";

import {
  markScratchpadRefreshFailed,
  markScratchpadRefreshSucceeded,
  markScratchpadSourceDirty,
  readScratchpadSourceState,
} from "../collaboration-state/index.js";
import type { HostProjectStore } from "../store/index.js";
import { observeRuntime } from "../runtime-observation.js";

import { readControlPlaneScratchpadSourceBatch } from "./scratchpad-refresh-start.js";
import type { ControlPlaneCommandResult } from "./types.js";

const SCRATCHPAD_AUTO_REFRESH_DEBOUNCE_MS = 5_000;
const SCRATCHPAD_AUTO_REFRESH_MAX_WAIT_MS = 45_000;
const SCRATCHPAD_AUTO_REFRESH_COOLDOWN_MS = 20_000;
const SCRATCHPAD_AUTO_REFRESH_FAILURE_BACKOFF_MS = 60_000;

type ActiveActivity = {
  activity_ref: ActivityRef;
  activity_kind: "run" | "procedure";
} | null;

type ScratchpadAutoRefreshSchedulerOptions = {
  onError?: (error: unknown) => void;
  canStartWork?: () => boolean;
  store: HostProjectStore;
  now: () => Date;
  readScratchpadRefreshBlocker: () => ActiveActivity;
  startScratchpadRefresh: () => ControlPlaneCommandResult<
    RefreshScratchpadDisposition,
    RefreshScratchpadResult
  >;
};

type TimerHandle = ReturnType<typeof setTimeout> & {
  unref?: () => void;
};

function addMilliseconds(date: Date, milliseconds: number): Date {
  return new Date(date.getTime() + milliseconds);
}

function millisecondsUntil(now: Date, isoDate: string): number {
  return Math.max(0, new Date(isoDate).getTime() - now.getTime());
}

function laterIso(left: string | undefined, right: string): string {
  if (left === undefined) {
    return right;
  }

  return new Date(left).getTime() > new Date(right).getTime() ? left : right;
}

export class ScratchpadAutoRefreshScheduler {
  private timer: TimerHandle | null = null;
  private debounceStartedAt: string | null = null;
  private latestSourceAt: string | null = null;
  private disposed = false;

  constructor(private readonly options: ScratchpadAutoRefreshSchedulerOptions) {}

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private canUseStore(): boolean {
    if (!this.options.store.db.open) {
      this.dispose();
      return false;
    }

    return true;
  }

  notifySourceChanged(): void {
    if (this.disposed || !this.canUseStore()) {
      return;
    }

    const now = this.options.now();
    const nowIso = now.toISOString();
    markScratchpadSourceDirty(this.options.store.db, { now: () => now });
    this.debounceStartedAt ??= nowIso;
    this.latestSourceAt = nowIso;
    this.scheduleNextAttempt();
  }

  notifyActivityChanged(): void {
    if (this.disposed) {
      return;
    }

    this.scheduleNextAttempt();
  }

  private scheduleNextAttempt(): void {
    if (this.options.canStartWork?.() === false) {
      this.clearTimer();
      return;
    }
    if (this.disposed) {
      this.clearTimer();
      return;
    }
    if (!this.canUseStore()) {
      return;
    }

    const state = readScratchpadSourceState(this.options.store.db);
    if (state.dirty_since === undefined) {
      this.clearTimer();
      this.debounceStartedAt = null;
      this.latestSourceAt = null;
      return;
    }

    if (state.in_flight !== undefined) {
      this.clearTimer();
      return;
    }

    const now = this.options.now();
    const debounceStart = this.debounceStartedAt ?? state.dirty_since;
    const latestSource = this.latestSourceAt ?? state.dirty_since;
    const quietDue = addMilliseconds(
      new Date(latestSource),
      SCRATCHPAD_AUTO_REFRESH_DEBOUNCE_MS,
    ).toISOString();
    const maxWaitDue = addMilliseconds(
      new Date(debounceStart),
      SCRATCHPAD_AUTO_REFRESH_MAX_WAIT_MS,
    ).toISOString();
    const debounceDue =
      new Date(quietDue).getTime() < new Date(maxWaitDue).getTime() ? quietDue : maxWaitDue;
    const cooldownDue =
      state.last_completed_at === undefined
        ? debounceDue
        : addMilliseconds(
            new Date(state.last_completed_at),
            SCRATCHPAD_AUTO_REFRESH_COOLDOWN_MS,
          ).toISOString();
    const dueAt = laterIso(laterIso(debounceDue, cooldownDue), state.backoff_until ?? debounceDue);

    this.setTimer(millisecondsUntil(now, dueAt));
  }

  private attemptRefresh(): void {
    if (this.options.canStartWork?.() === false) {
      this.clearTimer();
      return;
    }
    this.timer = null;
    if (this.disposed) {
      return;
    }
    if (!this.canUseStore()) {
      return;
    }

    const state = readScratchpadSourceState(this.options.store.db);
    if (state.dirty_since === undefined) {
      this.debounceStartedAt = null;
      this.latestSourceAt = null;
      return;
    }
    if (state.in_flight !== undefined) {
      return;
    }

    const now = this.options.now();
    if (
      state.backoff_until !== undefined &&
      new Date(state.backoff_until).getTime() > now.getTime()
    ) {
      this.scheduleNextAttempt();
      return;
    }
    if (this.options.readScratchpadRefreshBlocker() !== null) {
      return;
    }

    let sourceBatch;
    try {
      sourceBatch = readControlPlaneScratchpadSourceBatch(this.options.store);
    } catch {
      markScratchpadRefreshFailed(this.options.store.db, {
        backoffUntil: addMilliseconds(
          now,
          SCRATCHPAD_AUTO_REFRESH_FAILURE_BACKOFF_MS,
        ).toISOString(),
        now: this.options.now,
      });
      this.scheduleNextAttempt();
      return;
    }
    if (sourceBatch.source_message_count === 0) {
      markScratchpadRefreshSucceeded(this.options.store.db, { now: this.options.now });
      this.scheduleNextAttempt();
      return;
    }

    const result = this.options.startScratchpadRefresh();
    if (result.disposition.kind === "accepted" || result.disposition.kind === "already_running") {
      this.clearTimer();
      this.debounceStartedAt = null;
      this.latestSourceAt = null;
      return;
    }

    if (result.disposition.kind === "no_source_messages") {
      markScratchpadRefreshSucceeded(this.options.store.db, { now: this.options.now });
      this.scheduleNextAttempt();
      return;
    }

    markScratchpadRefreshFailed(this.options.store.db, {
      backoffUntil: addMilliseconds(now, SCRATCHPAD_AUTO_REFRESH_FAILURE_BACKOFF_MS).toISOString(),
      now: this.options.now,
    });
    this.scheduleNextAttempt();
  }

  private setTimer(delayMs: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      try {
        this.attemptRefresh();
      } catch (error) {
        observeRuntime(() => this.options.onError?.(error));
        if (!this.disposed && this.canUseStore())
          this.setTimer(SCRATCHPAD_AUTO_REFRESH_FAILURE_BACKOFF_MS);
      }
    }, delayMs);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer === null) {
      return;
    }

    clearTimeout(this.timer);
    this.timer = null;
  }
}
