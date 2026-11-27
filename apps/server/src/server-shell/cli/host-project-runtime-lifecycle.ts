type ControlPlaneLifecycleOwner = {
  beginShutdown: () => void;
  waitForIdle: () => Promise<void>;
};

type ChatAssistantLifecycleOwner = {
  stopAccepting: () => void;
  waitForIdle: () => Promise<void>;
};

type InvocationLifecycleOwner = {
  stopAccepting: () => void;
  closeActive: () => Promise<void>;
  waitForIdle: () => Promise<void>;
};

type CheckLifecycleOwner = {
  stopAccepting: () => void;
  terminateActive: () => Promise<void>;
  waitForIdle: () => Promise<void>;
};

type ApprovalLifecycleOwner = {
  clearPending: () => void;
  dispose: () => void;
};

export class HostProjectRuntimeShutdownError extends Error {
  constructor(
    public readonly code: "drain_timeout",
    message: string,
  ) {
    super(message);
    this.name = "HostProjectRuntimeShutdownError";
  }
}

const DEFAULT_GRACEFUL_DRAIN_MS = 1_000;
const DEFAULT_FORCED_DRAIN_MS = 10_000;

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function settlesWithin(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return await Promise.race([
    promise.then(() => true),
    wait(timeoutMs).then(() => false),
  ]);
}

export class HostProjectRuntimeLifecycle {
  private closePromise: Promise<void> | undefined;

  constructor(
    private readonly options: {
      controlPlane: ControlPlaneLifecycleOwner;
      chatAssistant: ChatAssistantLifecycleOwner;
      invocationCoordinator: InvocationLifecycleOwner;
      checkProcessCoordinator: CheckLifecycleOwner;
      approvalManager: ApprovalLifecycleOwner;
      gracefulDrainMs?: number;
      forcedDrainMs?: number;
    },
  ) {}

  close(): Promise<void> {
    this.closePromise ??= this.closeOnce();
    return this.closePromise;
  }

  private async closeOnce(): Promise<void> {
    this.options.controlPlane.beginShutdown();
    this.options.chatAssistant.stopAccepting();
    this.options.invocationCoordinator.stopAccepting();
    this.options.checkProcessCoordinator.stopAccepting();
    this.options.approvalManager.clearPending();

    const waitForOwners = () =>
      Promise.all([
        this.options.chatAssistant.waitForIdle(),
        this.options.controlPlane.waitForIdle(),
        this.options.invocationCoordinator.waitForIdle(),
        this.options.checkProcessCoordinator.waitForIdle(),
      ]).then(() => undefined);

    if (
      !(await settlesWithin(
        waitForOwners(),
        this.options.gracefulDrainMs ?? DEFAULT_GRACEFUL_DRAIN_MS,
      ))
    ) {
      await Promise.all([
        this.options.invocationCoordinator.closeActive(),
        this.options.checkProcessCoordinator.terminateActive(),
      ]);
      if (
        !(await settlesWithin(
          waitForOwners(),
          this.options.forcedDrainMs ?? DEFAULT_FORCED_DRAIN_MS,
        ))
      ) {
        throw new HostProjectRuntimeShutdownError(
          "drain_timeout",
          "Host project runtime did not settle within the bounded shutdown window.",
        );
      }
    }

    this.options.approvalManager.dispose();
  }
}
