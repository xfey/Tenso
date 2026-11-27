import {
  createArtifactInspectorEnvelope,
  isArtifactInspectorBridgeEvent,
  type ArtifactCandidateSummary,
  type ArtifactElementTarget,
  type ArtifactInspectorBridgeEvent,
} from "@tutti/artifact-inspector";

const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;

type PendingRequest = {
  expectedType: "selection" | "resolution";
  resolve: (event: ArtifactInspectorBridgeEvent) => void;
  reject: (error: Error) => void;
  timeout: number;
};

type ArtifactInspectorSetTimeout = (callback: () => void, delayMs: number) => number;
type ArtifactInspectorClearTimeout = (handle: number) => void;

type ArtifactInspectorControllerOptions = {
  iframe: HTMLIFrameElement;
  targetOrigin: string;
  onEvent?: (event: ArtifactInspectorBridgeEvent) => void;
  requestTimeoutMs?: number;
  createChannelId?: () => string;
  createMessageChannel?: () => MessageChannel;
  setTimeoutFn?: ArtifactInspectorSetTimeout;
  clearTimeoutFn?: ArtifactInspectorClearTimeout;
};

export class ArtifactInspectorControllerError extends Error {
  constructor(
    message: string,
    readonly code:
      | "artifact_inspector_unavailable"
      | "artifact_inspector_changed" = "artifact_inspector_unavailable",
  ) {
    super(message);
    this.name = "ArtifactInspectorControllerError";
  }
}

function exactHttpOrigin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ArtifactInspectorControllerError("Artifact preview origin is invalid");
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.origin !== value) {
    throw new ArtifactInspectorControllerError("Artifact preview origin must be exact");
  }
  return parsed.origin;
}

export class ArtifactInspectorController {
  readonly #iframe: HTMLIFrameElement;
  readonly #targetOrigin: string;
  readonly #onEvent: ((event: ArtifactInspectorBridgeEvent) => void) | undefined;
  readonly #requestTimeoutMs: number;
  readonly #createChannelId: () => string;
  readonly #createMessageChannel: () => MessageChannel;
  readonly #setTimeout: ArtifactInspectorSetTimeout;
  readonly #clearTimeout: ArtifactInspectorClearTimeout;
  #channelId: string | null = null;
  #port: MessagePort | null = null;
  #ready = false;
  #disposed = false;
  #requestSequence = 0;
  readonly #pending = new Map<string, PendingRequest>();

  constructor(options: ArtifactInspectorControllerOptions) {
    this.#iframe = options.iframe;
    this.#targetOrigin = exactHttpOrigin(options.targetOrigin);
    this.#onEvent = options.onEvent;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.#createChannelId = options.createChannelId ?? (() => crypto.randomUUID());
    this.#createMessageChannel = options.createMessageChannel ?? (() => new MessageChannel());
    this.#setTimeout = options.setTimeoutFn ?? window.setTimeout.bind(window);
    this.#clearTimeout = options.clearTimeoutFn ?? window.clearTimeout.bind(window);
  }

  get ready(): boolean {
    return this.#ready;
  }

  connect(): void {
    if (this.#disposed) {
      throw new ArtifactInspectorControllerError("Artifact inspector controller is disposed");
    }
    const targetWindow = this.#iframe.contentWindow;
    if (targetWindow === null) {
      throw new ArtifactInspectorControllerError("Artifact preview is not mounted");
    }

    this.#closeChannel("Artifact preview document changed", "artifact_inspector_changed");
    const channelId = this.#createChannelId();
    if (channelId.length === 0 || channelId.length > 128) {
      throw new ArtifactInspectorControllerError("Artifact inspector channel is invalid");
    }
    const channel = this.#createMessageChannel();
    this.#channelId = channelId;
    this.#port = channel.port1;
    this.#port.addEventListener("message", this.#onPortMessage);
    this.#port.start();

    try {
      targetWindow.postMessage(
        createArtifactInspectorEnvelope({ channelId, type: "connect", payload: {} }),
        this.#targetOrigin,
        [channel.port2],
      );
    } catch (error) {
      this.#closeChannel("Artifact inspector connection failed");
      throw error;
    }
  }

  activate(): void {
    this.#send("activate", {});
  }

  deactivate(): void {
    this.#send("deactivate", {});
  }

  clearHighlight(): void {
    this.#send("clear_highlight", {});
  }

  confirmCandidate(captureId: string, candidateIndex: number): Promise<ArtifactElementTarget> {
    return this.#request(
      "confirm_candidate",
      { capture_id: captureId, candidate_index: candidateIndex },
      "selection",
    ).then((event) => {
      if (event.type !== "selection") {
        throw new ArtifactInspectorControllerError(
          "Artifact inspector selection response is invalid",
        );
      }
      return event.payload.target;
    });
  }

  resolve(
    target: ArtifactElementTarget,
  ): Promise<"exact" | "context_only" | "ambiguous" | "missing"> {
    return this.#request("resolve", { target }, "resolution").then((event) => {
      if (event.type !== "resolution") {
        throw new ArtifactInspectorControllerError(
          "Artifact inspector resolution response is invalid",
        );
      }
      return event.payload.status;
    });
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    if (this.#port !== null) {
      try {
        this.deactivate();
      } catch {
        // The current document may already be gone. Channel cleanup remains authoritative.
      }
    }
    this.#disposed = true;
    this.#closeChannel("Artifact inspector controller was disposed");
  }

  #send<TType extends "activate" | "deactivate" | "clear_highlight">(
    type: TType,
    payload: Record<string, never>,
  ): void {
    const port = this.#port;
    const channelId = this.#channelId;
    if (this.#disposed || port === null || channelId === null || !this.#ready) {
      throw new ArtifactInspectorControllerError("Artifact inspector is not ready");
    }
    port.postMessage(createArtifactInspectorEnvelope({ channelId, type, payload }));
  }

  #request<TType extends "confirm_candidate" | "resolve", TPayload>(
    type: TType,
    payload: TPayload,
    expectedType: PendingRequest["expectedType"],
  ): Promise<ArtifactInspectorBridgeEvent> {
    const port = this.#port;
    const channelId = this.#channelId;
    if (this.#disposed || port === null || channelId === null || !this.#ready) {
      return Promise.reject(
        new ArtifactInspectorControllerError("Artifact inspector is not ready"),
      );
    }
    const requestId = `${channelId}:${++this.#requestSequence}`;
    return new Promise<ArtifactInspectorBridgeEvent>((resolve, reject) => {
      const timeout = this.#setTimeout(() => {
        this.#pending.delete(requestId);
        reject(new ArtifactInspectorControllerError("Artifact inspector request timed out"));
      }, this.#requestTimeoutMs);
      this.#pending.set(requestId, { expectedType, resolve, reject, timeout });
      port.postMessage(createArtifactInspectorEnvelope({ channelId, requestId, type, payload }));
    });
  }

  readonly #onPortMessage = (message: MessageEvent): void => {
    const event: unknown = message.data;
    const channelId = this.#channelId;
    if (
      channelId === null ||
      !isArtifactInspectorBridgeEvent(event) ||
      event.channel_id !== channelId
    ) {
      return;
    }
    if (event.type === "ready") {
      this.#ready = true;
    }

    const requestId = event.request_id;
    if (requestId !== undefined) {
      const pending = this.#pending.get(requestId);
      if (pending !== undefined) {
        if (event.type === "unavailable") {
          this.#clearTimeout(pending.timeout);
          this.#pending.delete(requestId);
          pending.reject(new ArtifactInspectorControllerError(event.payload.reason));
        } else if (event.type === pending.expectedType) {
          this.#clearTimeout(pending.timeout);
          this.#pending.delete(requestId);
          pending.resolve(event);
        }
      }
    }

    this.#onEvent?.(event);
  };

  #closeChannel(
    reason: string,
    code:
      | "artifact_inspector_unavailable"
      | "artifact_inspector_changed" = "artifact_inspector_unavailable",
  ): void {
    this.#ready = false;
    for (const pending of this.#pending.values()) {
      this.#clearTimeout(pending.timeout);
      pending.reject(new ArtifactInspectorControllerError(reason, code));
    }
    this.#pending.clear();
    if (this.#port !== null) {
      this.#port.removeEventListener("message", this.#onPortMessage);
      this.#port.close();
    }
    this.#port = null;
    this.#channelId = null;
  }
}

export function candidateSummariesFromEvent(
  event: ArtifactInspectorBridgeEvent,
): ArtifactCandidateSummary[] | null {
  return event.type === "candidates" ? event.payload.items : null;
}
