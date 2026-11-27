export type CodexAppServerInvocationLease = {
  isClosing?: () => boolean;
  setCloser: (closer: () => Promise<unknown>) => void;
  release: () => void;
};

type PendingAdmission = {
  resolve: (lease: CodexAppServerInvocationLease) => void;
  reject: (error: CodexAppServerAdmissionError) => void;
};

type ActiveAdmission = {
  closer?: () => Promise<unknown>;
  released: boolean;
  closing: boolean;
};

export class CodexAppServerAdmissionError extends Error {
  constructor(
    public readonly code: "admission_closed" | "queue_full",
    message: string,
  ) {
    super(message);
    this.name = "CodexAppServerAdmissionError";
  }
}

export class CodexAppServerInvocationCoordinator {
  private accepting = true;
  private active: ActiveAdmission | null = null;
  private readonly queue: PendingAdmission[] = [];
  private readonly idleWaiters = new Set<() => void>();
  private readonly maxQueued: number;

  constructor(options: { maxQueued?: number } = {}) {
    this.maxQueued = options.maxQueued ?? 32;
  }

  get activeCount(): number {
    return this.active === null ? 0 : 1;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  acquire(): Promise<CodexAppServerInvocationLease> {
    if (!this.accepting) {
      return Promise.reject(
        new CodexAppServerAdmissionError(
          "admission_closed",
          "Codex app-server admission is closed.",
        ),
      );
    }
    if (this.active === null) {
      return Promise.resolve(this.activate());
    }
    if (this.queue.length >= this.maxQueued) {
      return Promise.reject(
        new CodexAppServerAdmissionError("queue_full", "Codex app-server admission queue is full."),
      );
    }

    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
    });
  }

  stopAccepting(): void {
    if (!this.accepting) {
      return;
    }
    this.accepting = false;
    const error = new CodexAppServerAdmissionError(
      "admission_closed",
      "Codex app-server admission is closed.",
    );
    for (const pending of this.queue.splice(0)) {
      pending.reject(error);
    }
    this.resolveIdleIfNeeded();
  }

  async closeActive(): Promise<void> {
    const active = this.active;
    if (active !== null) active.closing = true;
    if (active?.closer !== undefined) {
      await active.closer();
    }
  }

  waitForIdle(): Promise<void> {
    if (this.active === null && this.queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.idleWaiters.add(resolve));
  }

  private activate(): CodexAppServerInvocationLease {
    const admission: ActiveAdmission = { released: false, closing: false };
    this.active = admission;
    return {
      isClosing: () => admission.closing || admission.released,
      setCloser: (closer) => {
        if (!admission.released) {
          admission.closer = closer;
        }
      },
      release: () => {
        if (admission.released) {
          return;
        }
        admission.released = true;
        if (this.active === admission) {
          this.active = null;
          this.startNext();
        }
      },
    };
  }

  private startNext(): void {
    if (!this.accepting) {
      this.resolveIdleIfNeeded();
      return;
    }
    const pending = this.queue.shift();
    if (pending === undefined) {
      this.resolveIdleIfNeeded();
      return;
    }
    pending.resolve(this.activate());
  }

  private resolveIdleIfNeeded(): void {
    if (this.active !== null || this.queue.length !== 0) {
      return;
    }
    for (const resolve of this.idleWaiters) {
      resolve();
    }
    this.idleWaiters.clear();
  }
}
