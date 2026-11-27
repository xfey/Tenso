import { RelayHostControlClientError, type RelayHostTunnelHandle } from "@tutti/relay-client";
import type { ProjectId } from "@tutti/shared/ids";

import { LaunchError } from "./errors.js";
import {
  inspectMachineProjectInventory,
  normalizeMachineWorkspacePath,
} from "./machine-project-inspector.js";
import type {
  HostLaunchRelaySummary,
  RegisteredRelayHostConnection,
} from "./relay-registration.js";

export type HostRelayConnectionManagerState =
  | {
      status: "unavailable";
      reason_code:
        | "not_started"
        | "relay_unavailable"
        | "workspace_missing"
        | "workspace_replaced"
        | "workspace_unreadable"
        | "fatal_error";
      error_code?: string;
      next_retry_at?: string;
      last_connection?: HostLaunchRelaySummary;
    }
  | {
      status: "connecting";
      attempt: 0;
    }
  | {
      status: "connected";
      connection: HostLaunchRelaySummary;
    }
  | {
      status: "reconnecting";
      attempt: number;
      next_retry_at?: string;
      last_connected_at?: string;
      last_connection?: HostLaunchRelaySummary;
    }
  | {
      status: "stopped";
    };

export type HostRelayConnectionManager = {
  start: () => Promise<HostLaunchRelaySummary>;
  reconnectNow: () => Promise<HostRelayConnectionManagerState>;
  refreshJoinUrl: () => Promise<HostLaunchRelaySummary>;
  getState: () => HostRelayConnectionManagerState;
  stop: () => Promise<void>;
};

export type CreateHostRelayConnectionManagerOptions = {
  tuttiHome: string;
  projectId: ProjectId;
  workspaceRoot: string;
  registerConnection: (options: {
    joinTokenMode: "reuse_active" | "rotate";
    signal: AbortSignal;
  }) => Promise<RegisteredRelayHostConnection>;
  connectTunnel: (registered: RegisteredRelayHostConnection) => RelayHostTunnelHandle;
  refreshJoinUrl?: (connection: HostLaunchRelaySummary) => Promise<HostLaunchRelaySummary>;
  onStateChange?: (state: HostRelayConnectionManagerState) => void;
  retryDelaysMs?: readonly number[];
  jitterRatio?: number;
  workspaceCheckIntervalMs?: number;
  now?: () => Date;
  random?: () => number;
};

type WorkspaceAvailability = "matching" | "missing" | "replaced" | "unreadable";

class WorkspaceUnavailableError extends Error {
  constructor(public readonly workspaceState: Exclude<WorkspaceAvailability, "matching">) {
    super(`Workspace is ${workspaceState}`);
    this.name = "WorkspaceUnavailableError";
  }
}

const DEFAULT_RETRY_DELAYS_MS = [0, 1_000, 2_000, 5_000, 10_000, 30_000] as const;
const DEFAULT_JITTER_RATIO = 0.2;
const DEFAULT_WORKSPACE_CHECK_INTERVAL_MS = 30_000;

function mergeKnownVisibleCapabilities(
  previous: HostLaunchRelaySummary | undefined,
  next: HostLaunchRelaySummary,
): HostLaunchRelaySummary {
  let merged = next;
  if (
    next.join_url === undefined &&
    previous?.join_url !== undefined &&
    previous.join_token_expires_at === next.join_token_expires_at
  ) {
    merged = {
      ...merged,
      join_url: previous.join_url,
      join_url_visibility: previous.join_url_visibility,
    };
  }

  const previousSetup = previous?.feishu_setup;
  const nextSetup = next.feishu_setup;
  if (
    previousSetup?.state === "pairing_required" &&
    previousSetup.visibility === "visible_once" &&
    nextSetup?.state === "pairing_required" &&
    nextSetup.visibility === "not_recoverable" &&
    nextSetup.expires_at !== undefined &&
    previousSetup.expires_at === nextSetup.expires_at
  ) {
    merged = { ...merged, feishu_setup: previousSetup };
  }

  return merged;
}

function retryableConnectionError(error: unknown): boolean {
  if (error instanceof RelayHostControlClientError) {
    return error.retryable;
  }
  if (error instanceof LaunchError) {
    return false;
  }

  return true;
}

function connectionErrorCode(error: unknown): string {
  if (error instanceof RelayHostControlClientError) {
    return error.relayErrorCode ?? error.code;
  }
  if (error instanceof LaunchError) {
    return error.code;
  }
  if (error instanceof Error && error.name.trim() !== "") {
    return error.name.slice(0, 80);
  }

  return "connection_failed";
}

class DefaultHostRelayConnectionManager implements HostRelayConnectionManager {
  private state: HostRelayConnectionManagerState = {
    status: "unavailable",
    reason_code: "not_started",
  };
  private readonly retryDelaysMs: readonly number[];
  private readonly jitterRatio: number;
  private readonly workspaceCheckIntervalMs: number;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly normalizedWorkspaceRoot: string;
  private scheduledTimer: ReturnType<typeof setTimeout> | undefined;
  private activeTunnel: RelayHostTunnelHandle | undefined;
  private pendingTunnel: RelayHostTunnelHandle | undefined;
  private attemptController: AbortController | undefined;
  private attemptPromise: Promise<HostLaunchRelaySummary> | undefined;
  private startPromise: Promise<HostLaunchRelaySummary> | undefined;
  private reconnectPromise: Promise<void> | undefined;
  private refreshPromise: Promise<HostLaunchRelaySummary> | undefined;
  private lastConnection: HostLaunchRelaySummary | undefined;
  private reconnectFailureCount = 0;
  private stopping = false;

  constructor(private readonly options: CreateHostRelayConnectionManagerOptions) {
    this.retryDelaysMs =
      options.retryDelaysMs === undefined || options.retryDelaysMs.length === 0
        ? DEFAULT_RETRY_DELAYS_MS
        : options.retryDelaysMs;
    this.jitterRatio = Math.max(0, Math.min(options.jitterRatio ?? DEFAULT_JITTER_RATIO, 1));
    this.workspaceCheckIntervalMs =
      options.workspaceCheckIntervalMs ?? DEFAULT_WORKSPACE_CHECK_INTERVAL_MS;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.normalizedWorkspaceRoot = normalizeMachineWorkspacePath(options.workspaceRoot);
  }

  getState(): HostRelayConnectionManagerState {
    return this.state;
  }

  async start(): Promise<HostLaunchRelaySummary> {
    if (this.state.status === "connected") {
      return this.state.connection;
    }
    if (this.stopping || this.state.status === "stopped") {
      throw new LaunchError(
        "relay_registration_failed",
        "Relay connection manager is stopped",
        "Start a new Tenso host process before reconnecting.",
      );
    }
    if (this.startPromise !== undefined) {
      return await this.startPromise;
    }

    const promise = (async () => {
      try {
        return await this.connectOnce("rotate", true);
      } catch (error) {
        this.handleInitialFailure(error);
        throw error;
      }
    })();
    this.startPromise = promise;
    void promise.then(
      () => {
        if (this.startPromise === promise) {
          this.startPromise = undefined;
        }
      },
      () => {
        if (this.startPromise === promise) {
          this.startPromise = undefined;
        }
      },
    );
    return await promise;
  }

  async reconnectNow(): Promise<HostRelayConnectionManagerState> {
    if (this.state.status === "connected" || this.state.status === "stopped") {
      return this.state;
    }

    this.clearScheduledTimer();
    await this.beginReconnect();
    return this.state;
  }

  async refreshJoinUrl(): Promise<HostLaunchRelaySummary> {
    if (this.refreshPromise !== undefined) {
      return await this.refreshPromise;
    }
    if (
      this.options.refreshJoinUrl === undefined ||
      this.state.status !== "connected" ||
      this.activeTunnel === undefined
    ) {
      throw new LaunchError(
        "relay_registration_failed",
        "Relay is not connected, so the join URL cannot be refreshed",
        "Wait for Relay reconnection, then retry `tenso invite`.",
      );
    }

    const connection = this.state.connection;
    const promise = (async () => {
      const refreshed = await this.options.refreshJoinUrl?.(connection);
      if (refreshed === undefined) {
        throw new LaunchError(
          "relay_registration_failed",
          "Relay join URL refresh is unavailable",
          "Retry after the Relay connection is restored.",
        );
      }
      if (
        this.state.status === "connected" &&
        this.state.connection.host_connection_ref === connection.host_connection_ref
      ) {
        this.lastConnection = refreshed;
        this.setState({ status: "connected", connection: refreshed });
      }
      return refreshed;
    })();
    this.refreshPromise = promise;
    void promise.then(
      () => {
        if (this.refreshPromise === promise) {
          this.refreshPromise = undefined;
        }
      },
      () => {
        if (this.refreshPromise === promise) {
          this.refreshPromise = undefined;
        }
      },
    );
    return await promise;
  }

  async stop(): Promise<void> {
    if (this.state.status === "stopped") {
      return;
    }

    this.stopping = true;
    this.clearScheduledTimer();
    this.attemptController?.abort();
    const pendingTunnel = this.pendingTunnel;
    const activeTunnel = this.activeTunnel;
    this.pendingTunnel = undefined;
    this.activeTunnel = undefined;
    pendingTunnel?.close(1000, "host stopping");
    if (activeTunnel !== pendingTunnel) {
      activeTunnel?.close(1000, "host stopping");
    }
    this.setState({ status: "stopped" });

    const pending: Promise<unknown>[] = [];
    if (this.startPromise !== undefined) {
      pending.push(this.startPromise);
    }
    if (this.reconnectPromise !== undefined) {
      pending.push(this.reconnectPromise);
    }
    if (this.attemptPromise !== undefined) {
      pending.push(this.attemptPromise);
    }
    await Promise.allSettled(pending);
  }

  private readWorkspaceAvailability(): WorkspaceAvailability {
    const inspection = inspectMachineProjectInventory(
      this.options.projectId,
      this.options.tuttiHome,
    );
    if (inspection.workspace.kind === "missing") {
      return "missing";
    }
    if (inspection.normalized_workspace_root !== this.normalizedWorkspaceRoot) {
      return "replaced";
    }
    if (inspection.workspace.kind === "matching") {
      return "matching";
    }
    if (
      inspection.workspace.kind === "replaced" ||
      inspection.workspace.kind === "not_a_tutti_project"
    ) {
      return "replaced";
    }
    return "unreadable";
  }

  private connectOnce(
    joinTokenMode: "reuse_active" | "rotate",
    initial: boolean,
  ): Promise<HostLaunchRelaySummary> {
    if (this.attemptPromise !== undefined) {
      return this.attemptPromise;
    }

    const promise = this.performConnectionAttempt(joinTokenMode, initial);
    this.attemptPromise = promise;
    void promise.then(
      () => {
        if (this.attemptPromise === promise) {
          this.attemptPromise = undefined;
        }
      },
      () => {
        if (this.attemptPromise === promise) {
          this.attemptPromise = undefined;
        }
      },
    );
    return promise;
  }

  private async performConnectionAttempt(
    joinTokenMode: "reuse_active" | "rotate",
    initial: boolean,
  ): Promise<HostLaunchRelaySummary> {
    const workspaceAvailability = this.readWorkspaceAvailability();
    if (workspaceAvailability !== "matching") {
      throw new WorkspaceUnavailableError(workspaceAvailability);
    }

    this.clearScheduledTimer();
    if (initial) {
      this.setState({ status: "connecting", attempt: 0 });
    } else {
      this.setState(this.reconnectingState());
    }

    const controller = new AbortController();
    this.attemptController = controller;
    let tunnel: RelayHostTunnelHandle | undefined;
    try {
      const registered = await this.options.registerConnection({
        joinTokenMode,
        signal: controller.signal,
      });
      if (this.stopping || controller.signal.aborted) {
        throw new Error("Relay connection attempt was cancelled");
      }

      tunnel = this.options.connectTunnel(registered);
      this.pendingTunnel = tunnel;
      await tunnel.connected;
      if (this.stopping || controller.signal.aborted) {
        tunnel.close(1000, "host stopping");
        throw new Error("Relay connection attempt was cancelled");
      }

      const connection = mergeKnownVisibleCapabilities(this.lastConnection, registered.summary);
      const previousTunnel = this.activeTunnel;
      this.pendingTunnel = undefined;
      this.activeTunnel = tunnel;
      this.lastConnection = connection;
      this.reconnectFailureCount = 0;
      this.setState({ status: "connected", connection });
      this.watchTunnel(tunnel);
      this.scheduleWorkspaceGuard();
      if (previousTunnel !== undefined && previousTunnel !== tunnel) {
        previousTunnel.close(1000, "connection replaced");
      }
      return connection;
    } catch (error) {
      if (tunnel !== undefined && this.activeTunnel !== tunnel) {
        tunnel.close(1000, "connection attempt failed");
      }
      throw error;
    } finally {
      if (this.pendingTunnel === tunnel) {
        this.pendingTunnel = undefined;
      }
      if (this.attemptController === controller) {
        this.attemptController = undefined;
      }
    }
  }

  private watchTunnel(tunnel: RelayHostTunnelHandle): void {
    void tunnel.closed.then(() => {
      if (this.stopping || this.activeTunnel !== tunnel) {
        return;
      }

      this.activeTunnel = undefined;
      this.clearScheduledTimer();
      this.scheduleReconnect();
    });
  }

  private beginReconnect(): Promise<void> {
    if (this.reconnectPromise !== undefined) {
      return this.reconnectPromise;
    }
    if (this.stopping || this.state.status === "stopped" || this.state.status === "connected") {
      return Promise.resolve();
    }

    const promise = (async () => {
      try {
        await this.connectOnce("reuse_active", false);
      } catch (error) {
        this.handleReconnectFailure(error);
      }
    })();
    this.reconnectPromise = promise;
    void promise.finally(() => {
      if (this.reconnectPromise === promise) {
        this.reconnectPromise = undefined;
      }
    });
    return promise;
  }

  private handleInitialFailure(error: unknown): void {
    if (this.stopping) {
      return;
    }
    if (error instanceof WorkspaceUnavailableError) {
      this.setWorkspaceUnavailable(error.workspaceState, false);
      return;
    }

    this.setState({
      status: "unavailable",
      reason_code: retryableConnectionError(error) ? "relay_unavailable" : "fatal_error",
      error_code: connectionErrorCode(error),
    });
  }

  private handleReconnectFailure(error: unknown): void {
    if (this.stopping) {
      return;
    }
    if (error instanceof WorkspaceUnavailableError) {
      this.setWorkspaceUnavailable(error.workspaceState, true);
      return;
    }
    if (!retryableConnectionError(error)) {
      this.setState({
        status: "unavailable",
        reason_code: "fatal_error",
        error_code: connectionErrorCode(error),
        ...(this.lastConnection === undefined ? {} : { last_connection: this.lastConnection }),
      });
      return;
    }

    this.reconnectFailureCount += 1;
    this.scheduleReconnect();
  }

  private setWorkspaceUnavailable(
    workspaceState: Exclude<WorkspaceAvailability, "matching">,
    allowMissingRecheck: boolean,
  ): void {
    const reasonCode =
      workspaceState === "missing"
        ? "workspace_missing"
        : workspaceState === "replaced"
          ? "workspace_replaced"
          : "workspace_unreadable";
    if (workspaceState === "missing" && allowMissingRecheck) {
      const nextRetryAt = new Date(
        this.now().getTime() + this.workspaceCheckIntervalMs,
      ).toISOString();
      this.setState({
        status: "unavailable",
        reason_code: reasonCode,
        next_retry_at: nextRetryAt,
        ...(this.lastConnection === undefined ? {} : { last_connection: this.lastConnection }),
      });
      this.scheduleTimer(this.workspaceCheckIntervalMs, () => {
        void this.beginReconnect();
      });
      return;
    }

    this.setState({
      status: "unavailable",
      reason_code: reasonCode,
      ...(this.lastConnection === undefined ? {} : { last_connection: this.lastConnection }),
    });
  }

  private scheduleReconnect(): void {
    if (this.stopping) {
      return;
    }
    const index = Math.min(this.reconnectFailureCount, this.retryDelaysMs.length - 1);
    const baseDelay = this.retryDelaysMs[index] ?? 0;
    const jitter =
      baseDelay === 0 ? 0 : Math.round(baseDelay * this.jitterRatio * (this.random() * 2 - 1));
    const delay = Math.max(0, baseDelay + jitter);
    const nextRetryAt = new Date(this.now().getTime() + delay).toISOString();
    this.setState({
      ...this.reconnectingState(),
      next_retry_at: nextRetryAt,
    });
    this.scheduleTimer(delay, () => {
      void this.beginReconnect();
    });
  }

  private reconnectingState(): Extract<
    HostRelayConnectionManagerState,
    { status: "reconnecting" }
  > {
    return {
      status: "reconnecting",
      attempt: this.reconnectFailureCount + 1,
      ...(this.lastConnection === undefined
        ? {}
        : {
            last_connected_at: this.lastConnection.connected_at,
            last_connection: this.lastConnection,
          }),
    };
  }

  private scheduleWorkspaceGuard(): void {
    this.scheduleTimer(this.workspaceCheckIntervalMs, () => {
      this.runWorkspaceGuard();
    });
  }

  private runWorkspaceGuard(): void {
    if (this.stopping || this.state.status !== "connected") {
      return;
    }
    const workspaceAvailability = this.readWorkspaceAvailability();
    if (workspaceAvailability === "matching") {
      this.scheduleWorkspaceGuard();
      return;
    }

    const tunnel = this.activeTunnel;
    this.activeTunnel = undefined;
    tunnel?.close(1000, "workspace unavailable");
    this.setWorkspaceUnavailable(workspaceAvailability, true);
  }

  private scheduleTimer(delayMs: number, callback: () => void): void {
    this.clearScheduledTimer();
    this.scheduledTimer = setTimeout(() => {
      this.scheduledTimer = undefined;
      callback();
    }, delayMs);
  }

  private clearScheduledTimer(): void {
    if (this.scheduledTimer !== undefined) {
      clearTimeout(this.scheduledTimer);
      this.scheduledTimer = undefined;
    }
  }

  private setState(state: HostRelayConnectionManagerState): void {
    this.state = state;
    try {
      this.options.onStateChange?.(state);
    } catch {
      // State observation must not interrupt the connection lifecycle.
    }
  }
}

export function createHostRelayConnectionManager(
  options: CreateHostRelayConnectionManagerOptions,
): HostRelayConnectionManager {
  return new DefaultHostRelayConnectionManager(options);
}
