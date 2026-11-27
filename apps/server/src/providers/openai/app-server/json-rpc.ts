import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import { redactText } from "@tutti/shared/utils";

export type CodexAppServerRequestId = number | string;

export type CodexAppServerJsonRpcResponse = {
  id: CodexAppServerRequestId;
  result?: unknown;
  error?: {
    code?: number | string;
    message?: string;
    data?: unknown;
  };
};

export type CodexAppServerJsonRpcNotification = {
  method: string;
  params?: unknown;
};

export type CodexAppServerJsonRpcServerRequest = {
  id: CodexAppServerRequestId;
  method: string;
  params?: unknown;
};

type PendingRequest = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

type NotificationWaiter = {
  predicate: (notification: CodexAppServerJsonRpcNotification) => boolean;
  resolve: (notification: CodexAppServerJsonRpcNotification) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

type ServerRequestWaiter = {
  resolve: (request: CodexAppServerJsonRpcServerRequest) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export type CodexAppServerJsonRpcError = {
  code: number | string;
  message: string;
  data?: unknown;
};

export type CodexAppServerJsonRpcClientOptions = {
  onNotification?: (notification: CodexAppServerJsonRpcNotification) => void;
  onServerRequest?: (request: CodexAppServerJsonRpcServerRequest) => void;
};

export class CodexAppServerProtocolError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "CodexAppServerProtocolError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeProtocolError(method: string, error: unknown): CodexAppServerProtocolError {
  if (!isRecord(error)) {
    return new CodexAppServerProtocolError(
      `Codex app-server request failed: ${method}`,
      "protocol_error",
    );
  }

  const rawCode = error.code;
  const code = typeof rawCode === "string" || typeof rawCode === "number" ? rawCode : "error";
  const rawMessage = error.message;
  const message = typeof rawMessage === "string" ? redactText(rawMessage) : "protocol_error";

  return new CodexAppServerProtocolError(
    `Codex app-server request failed: ${method}: ${code}: ${message}`,
    "request_failed",
  );
}

export class CodexAppServerJsonRpcClient {
  private readonly decoder = new StringDecoder("utf8");
  private readonly pendingRequests = new Map<CodexAppServerRequestId, PendingRequest>();
  private readonly notificationWaiters = new Set<NotificationWaiter>();
  private readonly serverRequestWaiters = new Set<ServerRequestWaiter>();
  private nextRequestId = 1;
  private stdoutBuffer = "";
  private closed = false;
  private stderrText = "";
  private stdoutText = "";
  private lastActivityIso: string | undefined;
  private readonly notificationList: CodexAppServerJsonRpcNotification[] = [];
  private readonly serverRequestList: CodexAppServerJsonRpcServerRequest[] = [];
  private readonly unresolvedServerRequestIds = new Set<CodexAppServerRequestId>();

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options: CodexAppServerJsonRpcClientOptions = {},
  ) {
    child.stdout.on("data", (chunk: Buffer) => this.handleStdout(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      this.recordActivity();
      this.stderrText += chunk.toString("utf8");
    });
    child.on("exit", (code, signal) => {
      this.closed = true;
      this.rejectAll(
        new CodexAppServerProtocolError(
          `Codex app-server exited before request completed: code=${code ?? "null"} signal=${
            signal ?? "null"
          }`,
          "process_exited",
        ),
      );
    });
    child.on("error", (error) => {
      this.closed = true;
      this.rejectAll(
        new CodexAppServerProtocolError(
          `Codex app-server process error: ${redactText(error.message)}`,
          "process_error",
        ),
      );
    });
  }

  get notifications(): readonly CodexAppServerJsonRpcNotification[] {
    return this.notificationList;
  }

  get serverRequests(): readonly CodexAppServerJsonRpcServerRequest[] {
    return this.serverRequestList;
  }

  get stderr(): string {
    return this.stderrText;
  }

  get rawStdout(): string {
    return this.stdoutText;
  }

  get lastActivityAt(): string | undefined {
    return this.lastActivityIso;
  }

  isServerRequestPending(id: CodexAppServerRequestId): boolean {
    return this.unresolvedServerRequestIds.has(id);
  }

  waitForOutputSettle(options: { quietMs: number; maxWaitMs: number }): Promise<void> {
    const startedAt = Date.now();
    let lastChangedAt = startedAt;
    let lastStdoutLength = this.stdoutText.length;
    let lastStderrLength = this.stderrText.length;

    return new Promise((resolve) => {
      const tick = () => {
        const now = Date.now();
        if (
          this.stdoutText.length !== lastStdoutLength ||
          this.stderrText.length !== lastStderrLength
        ) {
          lastStdoutLength = this.stdoutText.length;
          lastStderrLength = this.stderrText.length;
          lastChangedAt = now;
        }

        if (now - lastChangedAt >= options.quietMs || now - startedAt >= options.maxWaitMs) {
          resolve();
          return;
        }

        const remainingMaxWaitMs = Math.max(1, options.maxWaitMs - (now - startedAt));
        setTimeout(tick, Math.min(options.quietMs, remainingMaxWaitMs));
      };

      setTimeout(tick, 0);
    });
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new CodexAppServerProtocolError("Codex app-server process is closed", "process_closed"),
      );
    }

    const id = this.nextRequestId;
    this.nextRequestId += 1;

    const message = params === undefined ? { id, method } : { id, method, params };
    const payload = `${JSON.stringify(message)}\n`;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(
          new CodexAppServerProtocolError(
            `Codex app-server request timed out: ${method}`,
            "request_timeout",
          ),
        );
      }, timeoutMs);

      this.pendingRequests.set(id, {
        method,
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      this.child.stdin.write(payload, (error) => {
        if (error === undefined || error === null) {
          return;
        }

        const pending = this.pendingRequests.get(id);
        if (pending !== undefined) {
          clearTimeout(pending.timer);
          this.pendingRequests.delete(id);
          pending.reject(
            new CodexAppServerProtocolError(
              `Codex app-server stdin write failed: ${redactText(error.message)}`,
              "stdin_write_failed",
            ),
          );
        }
      });
    });
  }

  notify(method: string, params?: unknown): void {
    const message = params === undefined ? { method } : { method, params };
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  waitForNotification(
    predicate: (notification: CodexAppServerJsonRpcNotification) => boolean,
    timeoutMs: number,
  ): Promise<CodexAppServerJsonRpcNotification> {
    const existing = this.notificationList.find(predicate);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      const waiter: NotificationWaiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.notificationWaiters.delete(waiter);
          reject(
            new CodexAppServerProtocolError(
              "Timed out waiting for Codex app-server notification",
              "notification_timeout",
            ),
          );
        }, timeoutMs),
      };

      this.notificationWaiters.add(waiter);
    });
  }

  waitForServerRequest(timeoutMs: number): Promise<CodexAppServerJsonRpcServerRequest> {
    const existing = this.serverRequestList.find((request) =>
      this.unresolvedServerRequestIds.has(request.id),
    );
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      const waiter: ServerRequestWaiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.serverRequestWaiters.delete(waiter);
          reject(
            new CodexAppServerProtocolError(
              "Timed out waiting for Codex app-server server request",
              "server_request_timeout",
            ),
          );
        }, timeoutMs),
      };

      this.serverRequestWaiters.add(waiter);
    });
  }

  respondToServerRequest(id: CodexAppServerRequestId, result: unknown): void {
    this.writeServerRequestResponse(id, { id, result });
  }

  rejectServerRequest(id: CodexAppServerRequestId, error: CodexAppServerJsonRpcError): void {
    this.writeServerRequestResponse(id, { id, error });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.rejectAll(
      new CodexAppServerProtocolError("Codex app-server protocol client is closed", "process_closed"),
    );
    if (!this.child.stdin.destroyed) {
      this.child.stdin.end();
    }
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();

    for (const waiter of this.notificationWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.notificationWaiters.clear();

    for (const waiter of this.serverRequestWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.serverRequestWaiters.clear();
    this.unresolvedServerRequestIds.clear();
  }

  private writeServerRequestResponse(
    id: CodexAppServerRequestId,
    message: CodexAppServerJsonRpcResponse,
  ): void {
    if (this.closed) {
      throw new CodexAppServerProtocolError(
        "Codex app-server process is closed",
        "process_closed",
      );
    }
    if (!this.unresolvedServerRequestIds.has(id)) {
      throw new CodexAppServerProtocolError(
        `Codex app-server server request is not pending: ${String(id)}`,
        "server_request_not_pending",
      );
    }

    this.unresolvedServerRequestIds.delete(id);
    this.child.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
      if (error === undefined || error === null) {
        return;
      }

      this.rejectAll(
        new CodexAppServerProtocolError(
          `Codex app-server stdin write failed: ${redactText(error.message)}`,
          "stdin_write_failed",
        ),
      );
    });
  }

  private handleStdout(chunk: Buffer): void {
    this.recordActivity();
    const text = this.decoder.write(chunk);
    this.stdoutText += text;
    this.stdoutBuffer += text;

    for (;;) {
      const newlineIndex = this.stdoutBuffer.indexOf("\n");
      if (newlineIndex < 0) {
        return;
      }

      const line = this.stdoutBuffer.slice(0, newlineIndex).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (line === "") {
        continue;
      }

      this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    this.recordActivity();
    let message: unknown;
    try {
      message = JSON.parse(line) as unknown;
    } catch {
      this.rejectAll(
        new CodexAppServerProtocolError(
          "Failed to parse Codex app-server JSONL message",
          "json_parse_failed",
        ),
      );
      return;
    }

    if (!isRecord(message)) {
      return;
    }

    if ("id" in message && (typeof message.id === "number" || typeof message.id === "string")) {
      if ("method" in message && typeof message.method === "string") {
        this.recordServerRequest({
          id: message.id,
          method: message.method,
          params: message.params,
        });
        return;
      }

      const pending = this.pendingRequests.get(message.id);
      if (pending === undefined) {
        return;
      }

      clearTimeout(pending.timer);
      this.pendingRequests.delete(message.id);

      if ("error" in message && message.error !== undefined) {
        pending.reject(normalizeProtocolError(pending.method, message.error));
        return;
      }

      pending.resolve(message.result);
      return;
    }

    if ("method" in message && typeof message.method === "string") {
      this.recordNotification({
        method: message.method,
        params: message.params,
      });
    }
  }

  private recordNotification(notification: CodexAppServerJsonRpcNotification): void {
    this.recordActivity();
    this.notificationList.push(notification);
    try {
      this.options.onNotification?.(notification);
    } catch {
      // Runtime observers must not affect JSON-RPC delivery.
    }

    for (const waiter of Array.from(this.notificationWaiters)) {
      if (!waiter.predicate(notification)) {
        continue;
      }

      clearTimeout(waiter.timer);
      this.notificationWaiters.delete(waiter);
      waiter.resolve(notification);
    }
  }

  private recordServerRequest(request: CodexAppServerJsonRpcServerRequest): void {
    this.recordActivity();
    this.serverRequestList.push(request);
    this.unresolvedServerRequestIds.add(request.id);
    try {
      this.options.onServerRequest?.(request);
    } catch {
      // Runtime observers must not affect interactive request handling.
    }

    for (const waiter of Array.from(this.serverRequestWaiters)) {
      clearTimeout(waiter.timer);
      this.serverRequestWaiters.delete(waiter);
      waiter.resolve(request);
    }
  }

  private recordActivity(): void {
    this.lastActivityIso = new Date().toISOString();
  }
}
