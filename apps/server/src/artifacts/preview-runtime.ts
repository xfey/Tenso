import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import type { ArtifactProjection, GetArtifactsResponse } from "@tutti/shared/schemas/api";
import { redactAndTruncateText } from "@tutti/shared/utils";

import { WorkspaceOpsError } from "../workspace-ops/errors.js";

import { readLiveArtifactDeclaration, type LiveArtifactDeclaration } from "./live-manifest.js";
import {
  allocateArtifactPreviewPort,
  ArtifactDiagnosticBuffer,
  cleanupArtifactProcessRuntime,
  createArtifactPreviewEnv,
  createArtifactProcessRuntime,
  spawnArtifactPreviewProcess,
  terminateArtifactProcessTree,
  type ArtifactPreviewProcessPlan,
  type ArtifactProcessRuntime,
} from "./process-boundary.js";
import {
  readArtifactStaticPreview,
  rewriteArtifactPreviewResourceUrls,
  type ArtifactStaticPreviewFile,
} from "./static-preview.js";

export type ArtifactServerPreviewResponse = {
  status_code: number;
  headers: Record<string, string>;
  content: Buffer;
};

export type ArtifactPreviewHttpMethod =
  | "GET"
  | "HEAD"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "OPTIONS";

export type ArtifactPreviewManagerOptions = {
  baseEnv?: NodeJS.ProcessEnv;
  spawnProcess?: (plan: ArtifactPreviewProcessPlan) => ChildProcessWithoutNullStreams;
  terminateProcess?: (child: ChildProcessWithoutNullStreams) => Promise<void>;
  fetchImpl?: typeof fetch;
  allocatePort?: () => number | Promise<number>;
  createProcessRuntime?: () => ArtifactProcessRuntime;
  cleanupProcessRuntime?: (runtime: ArtifactProcessRuntime) => void;
  clockMs?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  onStatusChange?: () => void;
  readyTimeoutMs?: number;
  readyProbeIntervalMs?: number;
  readyProbeRequestTimeoutMs?: number;
  requestTimeoutMs?: number;
  requestBodyLimitBytes?: number;
  responseBodyLimitBytes?: number;
  idleStopTtlMs?: number;
};

export type ArtifactPreviewLeaseOptions = {
  viewerId: string;
  workspaceRoot: string;
};

type PreviewRuntimeStatus = "starting" | "ready" | "failed" | "idle";

type PreviewState = {
  generation: string;
  declaration: Extract<LiveArtifactDeclaration, { status: "declared" }>;
  entryPath: string;
  cwdPath: string;
  status: PreviewRuntimeStatus;
  child: ChildProcessWithoutNullStreams | undefined;
  processRuntime: ArtifactProcessRuntime | undefined;
  port: number | undefined;
  launchAttempt: number;
  errorMessage: string | undefined;
  errorCode?: string;
  diagnostics: ArtifactDiagnosticBuffer;
};

type ServerDeclaration = Extract<LiveArtifactDeclaration, { status: "declared" }> & {
  runtime: Extract<
    Extract<LiveArtifactDeclaration, { status: "declared" }>["runtime"],
    { kind: "server" }
  >;
};

type ReadyProbeResult =
  | { kind: "ready" }
  | { kind: "retry" }
  | { kind: "invalid"; message: string };

export const ARTIFACT_PREVIEW_REQUEST_BODY_LIMIT_BYTES = 1024 * 1024;
export const ARTIFACT_PREVIEW_RESPONSE_BODY_LIMIT_BYTES = 5 * 1024 * 1024;
export const ARTIFACT_PREVIEW_BASE_PATH = "/artifacts/preview" as const;

const DEFAULT_READY_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_READY_PROBE_INTERVAL_MS = 250;
const DEFAULT_READY_PROBE_REQUEST_TIMEOUT_MS = 2_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_IDLE_STOP_TTL_MS = 120_000;
const MAX_READY_REDIRECTS = 3;
const MAX_PORT_LAUNCH_ATTEMPTS = 2;

const ALLOWED_REQUEST_HEADERS = new Set([
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "if-match",
  "if-modified-since",
  "if-none-match",
  "if-unmodified-since",
  "pragma",
  "range",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
]);

const RESPONSE_HEADER_DENYLIST = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "www-authenticate",
]);

const SENSITIVE_RESPONSE_HEADER_PATTERN =
  /authorization|cookie|credential|proxy-auth|secret|token|x-api[-_]?key/iu;

function buildServerPreviewUrl(options: {
  basePath?: string | undefined;
  entryPath: string;
  generation: string;
}): string {
  const basePath = (options.basePath ?? ARTIFACT_PREVIEW_BASE_PATH).replace(/\/+$/u, "");
  const normalizedEntryPath =
    options.entryPath === "/" ? "/" : `/${options.entryPath.replace(/^\/+/, "")}`;
  const separator = normalizedEntryPath.includes("?") ? "&" : "?";

  return `${basePath}${normalizedEntryPath}${separator}g=${encodeURIComponent(options.generation)}`;
}

function buildStaticPreviewUrl(options: {
  basePath?: string | undefined;
  entryPath: string;
  generation: string;
}): string {
  const basePath = (options.basePath ?? ARTIFACT_PREVIEW_BASE_PATH).replace(/\/+$/u, "");
  const encodedEntryPath = options.entryPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const path = encodedEntryPath.length === 0 ? basePath : `${basePath}/${encodedEntryPath}`;
  return `${path}?g=${encodeURIComponent(options.generation)}`;
}

function projectionWithState(options: {
  declaration: Extract<LiveArtifactDeclaration, { status: "declared" }>;
  state: PreviewState;
  previewBasePath?: string | undefined;
}): ArtifactProjection {
  const artifact = options.declaration.manifest.artifact;
  const baseProjection: ArtifactProjection = {
    status: "declared",
    preview_generation: options.state.generation,
    artifact: {
      title: artifact.title,
      kind: artifact.kind,
      network: artifact.network,
    },
    preview: {
      status: "idle",
    },
  };
  const state = options.state;

  if (state.status === "ready") {
    const url =
      artifact.kind === "static" && options.declaration.runtime.kind === "static"
        ? buildStaticPreviewUrl({
            basePath: options.previewBasePath,
            entryPath: options.declaration.runtime.entry_path,
            generation: state.generation,
          })
        : buildServerPreviewUrl({
            basePath: options.previewBasePath,
            entryPath: state.entryPath,
            generation: state.generation,
          });
    return {
      ...baseProjection,
      preview: {
        status: "ready",
        url,
      },
    };
  }

  return {
    ...baseProjection,
    preview: {
      status: state.status,
      ...(state.errorCode === undefined ? {} : { error_code: state.errorCode }),
      ...(state.errorMessage === undefined ? {} : { error_message: state.errorMessage }),
    },
  };
}

function isContainedPath(root: string, target: string): boolean {
  const relativePath = relative(root, target);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function resolveServerCwd(workspaceRoot: string, cwdPath: string): string {
  try {
    const repoRealPath = realpathSync.native(workspaceRoot);
    const cwdRealPath = realpathSync.native(resolve(repoRealPath, cwdPath));
    if (!isContainedPath(repoRealPath, cwdRealPath) || !lstatSync(cwdRealPath).isDirectory()) {
      throw new Error("Server artifact cwd is not a contained directory");
    }
    return cwdRealPath;
  } catch {
    throw new WorkspaceOpsError("validation_failed", "Server artifact cwd is not usable");
  }
}

function normalizePreviewRequestPath(path: string | undefined): string {
  if (path === undefined || path.trim() === "") {
    return "/";
  }

  const withoutQuery = path.split("?")[0] ?? "";
  const normalized = withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`;
  let decoded: string;
  try {
    decoded = decodeURIComponent(normalized);
  } catch {
    throw new WorkspaceOpsError("bad_request", "Artifact preview path is invalid");
  }
  if (
    decoded.includes("\\") ||
    decoded.includes("\0") ||
    decoded.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw new WorkspaceOpsError("forbidden", "Artifact preview path is not allowed");
  }

  return normalized;
}

function responseLooksLikeHtml(content: Buffer): boolean {
  const prefix = content.subarray(0, 1024).toString("utf8").trimStart().toLowerCase();
  return prefix.startsWith("<!doctype html") || prefix.startsWith("<html");
}

async function readBoundedResponseBody(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new WorkspaceOpsError("validation_failed", "Artifact preview response is too large");
  }
  if (response.body === null) {
    return Buffer.alloc(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        break;
      }
      const value: unknown = result.value;
      if (!(value instanceof Uint8Array)) {
        throw new WorkspaceOpsError(
          "validation_failed",
          "Artifact preview response body is invalid",
        );
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new WorkspaceOpsError("validation_failed", "Artifact preview response is too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

function filteredResponseHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    const normalized = key.toLowerCase();
    if (
      !RESPONSE_HEADER_DENYLIST.has(normalized) &&
      !SENSITIVE_RESPONSE_HEADER_PATTERN.test(normalized) &&
      normalized !== "location"
    ) {
      result[normalized] = value;
    }
  });

  return result;
}

function sanitizeRequestHeaders(
  headers: Record<string, string | undefined> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const normalized = name.toLowerCase();
    if (value !== undefined && ALLOWED_REQUEST_HEADERS.has(normalized)) {
      result[normalized] = value;
    }
  }
  return result;
}

function safeRedirectLocation(options: {
  location: string;
  localUrl: URL;
  state: PreviewState;
}): string {
  const redirected = new URL(options.location, options.localUrl);
  if (redirected.origin !== options.localUrl.origin) {
    throw new WorkspaceOpsError(
      "validation_failed",
      "Artifact preview redirect left the managed preview instance",
    );
  }

  redirected.searchParams.set("g", options.state.generation);
  return `${ARTIFACT_PREVIEW_BASE_PATH}${redirected.pathname}${redirected.search}${redirected.hash}`;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
}

function processIsAlive(child: ChildProcessWithoutNullStreams | undefined): boolean {
  return child !== undefined && child.exitCode === null && child.signalCode === null;
}

export function isArtifactPreviewHttpMethod(method: string): method is ArtifactPreviewHttpMethod {
  return (
    method === "GET" ||
    method === "HEAD" ||
    method === "POST" ||
    method === "PUT" ||
    method === "PATCH" ||
    method === "DELETE" ||
    method === "OPTIONS"
  );
}

export class ArtifactPreviewManager {
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly spawnProcess: (
    plan: ArtifactPreviewProcessPlan,
  ) => ChildProcessWithoutNullStreams;
  private readonly terminateProcess: (child: ChildProcessWithoutNullStreams) => Promise<void>;
  private readonly fetchImpl: typeof fetch;
  private readonly allocatePort: () => number | Promise<number>;
  private readonly createProcessRuntime: () => ArtifactProcessRuntime;
  private readonly cleanupProcessRuntime: (runtime: ArtifactProcessRuntime) => void;
  private readonly clockMs: () => number;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private readonly onStatusChange: () => void;
  private readonly readyTimeoutMs: number;
  private readonly readyProbeIntervalMs: number;
  private readonly readyProbeRequestTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly requestBodyLimitBytes: number;
  private readonly responseBodyLimitBytes: number;
  private readonly idleStopTtlMs: number;
  private readonly pendingTasks = new Set<Promise<void>>();
  private readonly leases = new Map<string, number>();
  private leaseSweepTimer: ReturnType<typeof setTimeout> | undefined;
  private state: PreviewState | undefined;
  private declaration: LiveArtifactDeclaration | undefined;
  private lastProjection: ArtifactProjection = { status: "not_declared" };
  private workspaceUpdating = false;
  private nextGenerationSequence = 0;

  constructor(options: ArtifactPreviewManagerOptions = {}) {
    this.baseEnv = options.baseEnv ?? process.env;
    this.spawnProcess = options.spawnProcess ?? spawnArtifactPreviewProcess;
    this.terminateProcess = options.terminateProcess ?? terminateArtifactProcessTree;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.allocatePort = options.allocatePort ?? allocateArtifactPreviewPort;
    this.createProcessRuntime = options.createProcessRuntime ?? createArtifactProcessRuntime;
    this.cleanupProcessRuntime = options.cleanupProcessRuntime ?? cleanupArtifactProcessRuntime;
    this.clockMs = options.clockMs ?? (() => Date.now());
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;
    this.onStatusChange = options.onStatusChange ?? (() => {});
    this.readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.readyProbeIntervalMs = options.readyProbeIntervalMs ?? DEFAULT_READY_PROBE_INTERVAL_MS;
    this.readyProbeRequestTimeoutMs =
      options.readyProbeRequestTimeoutMs ?? DEFAULT_READY_PROBE_REQUEST_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.requestBodyLimitBytes =
      options.requestBodyLimitBytes ?? ARTIFACT_PREVIEW_REQUEST_BODY_LIMIT_BYTES;
    this.responseBodyLimitBytes =
      options.responseBodyLimitBytes ?? ARTIFACT_PREVIEW_RESPONSE_BODY_LIMIT_BYTES;
    this.idleStopTtlMs = options.idleStopTtlMs ?? DEFAULT_IDLE_STOP_TTL_MS;
  }

  readProjection(
    options: { workspaceRoot?: string; previewBasePath?: string } = {},
  ): GetArtifactsResponse {
    if (this.declaration === undefined && options.workspaceRoot !== undefined) {
      this.initializeWorkspace({ workspaceRoot: options.workspaceRoot });
    }
    return {
      artifact: this.currentProjection(options.previewBasePath),
    };
  }

  initializeWorkspace(options: { workspaceRoot: string }): void {
    if (this.declaration !== undefined || this.state !== undefined) {
      return;
    }
    this.refreshDeclaration(options.workspaceRoot, false, false);
  }

  renewLease(options: ArtifactPreviewLeaseOptions): void {
    const nowMs = this.clockMs();
    this.pruneExpiredLeases(nowMs);
    const hadActiveLease = this.leases.size > 0;
    this.leases.set(options.viewerId, nowMs);
    this.scheduleLeaseSweep(nowMs);

    if (!hadActiveLease) {
      this.ensurePreview(options.workspaceRoot);
    }
  }

  beginWorkspaceUpdate(): void {
    if (this.workspaceUpdating) {
      return;
    }
    this.workspaceUpdating = true;
    this.stopCurrentProcess();
  }

  settleWorkspaceUpdate(options: { workspaceRoot: string }): void {
    this.workspaceUpdating = false;
    this.refreshDeclaration(options.workspaceRoot, this.leases.size > 0);
  }

  async fetchServerPreview(options: {
    workspaceRoot: string;
    path: string | undefined;
    method: ArtifactPreviewHttpMethod;
    query?: string;
    headers?: Record<string, string | undefined>;
    body?: Buffer;
  }): Promise<ArtifactServerPreviewResponse> {
    if (options.body !== undefined && options.body.byteLength > this.requestBodyLimitBytes) {
      throw new WorkspaceOpsError("validation_failed", "Artifact preview request is too large");
    }
    if ((options.method === "GET" || options.method === "HEAD") && options.body !== undefined) {
      throw new WorkspaceOpsError(
        "bad_request",
        "Artifact preview request method cannot have a body",
      );
    }

    const state = this.state;
    if (state?.declaration.runtime.kind !== "server") {
      throw new WorkspaceOpsError("not_found", "Artifact preview is not running");
    }
    if (state.status !== "ready" || state.port === undefined || !processIsAlive(state.child)) {
      if (state.status === "ready") {
        this.failState(
          state,
          "Preview process is no longer running",
          "artifact_preview_process_stopped",
        );
      }
      throw new WorkspaceOpsError("validation_failed", "Artifact preview is not ready");
    }

    const requestPath = normalizePreviewRequestPath(options.path);
    const localUrl = new URL(`http://127.0.0.1:${state.port}${requestPath}`);
    const query = new URLSearchParams(options.query?.replace(/^\?/u, "") ?? "");
    const requestedGeneration = query.get("g");
    if (requestedGeneration !== state.generation) {
      throw new WorkspaceOpsError("not_found", "Artifact preview generation is stale");
    }
    query.delete("g");
    localUrl.search = query.toString();

    const requestHeaders = sanitizeRequestHeaders(options.headers);
    if (options.headers?.origin !== undefined) {
      requestHeaders.origin = localUrl.origin;
    }
    const controller = new AbortController();
    const timeout = this.setTimeoutFn(() => controller.abort(), this.requestTimeoutMs);
    unrefTimer(timeout);
    try {
      const response = await this.fetchImpl(localUrl, {
        method: options.method,
        headers: requestHeaders,
        ...(options.body === undefined ? {} : { body: options.body }),
        redirect: "manual",
        signal: controller.signal,
      });
      const content = await readBoundedResponseBody(response, this.responseBodyLimitBytes);
      if (
        this.state !== state ||
        state.status !== "ready" ||
        state.port === undefined ||
        !processIsAlive(state.child)
      ) {
        throw new WorkspaceOpsError("not_found", "Artifact preview instance is stale");
      }

      const headers = filteredResponseHeaders(response.headers);
      const location = response.headers.get("location");
      if (location !== null) {
        headers.location = safeRedirectLocation({ location, localUrl, state });
      }
      const rewrittenContent = rewriteArtifactPreviewResourceUrls({
        mediaType: headers["content-type"],
        resourcePath: requestPath,
        content,
      });

      return {
        status_code: response.status,
        headers,
        content: rewrittenContent,
      };
    } catch (error) {
      if (error instanceof WorkspaceOpsError) {
        throw error;
      }
      throw new WorkspaceOpsError(
        "validation_failed",
        controller.signal.aborted
          ? "Artifact preview request timed out"
          : "Artifact preview request failed",
      );
    } finally {
      this.clearTimeoutFn(timeout);
    }
  }

  readStaticPreview(options: {
    workspaceRoot: string;
    path: string | undefined;
    query?: string;
  }): ArtifactStaticPreviewFile {
    const state = this.state;
    if (
      state?.declaration.runtime.kind !== "static" ||
      state.status !== "ready" ||
      this.workspaceUpdating
    ) {
      throw new WorkspaceOpsError("not_found", "Artifact preview is not ready");
    }
    const query = new URLSearchParams(options.query?.replace(/^\?/u, "") ?? "");
    const requestedGeneration = query.get("g");
    if (requestedGeneration !== state.generation) {
      throw new WorkspaceOpsError("not_found", "Artifact preview generation is stale");
    }

    return readArtifactStaticPreview({
      workspaceRoot: options.workspaceRoot,
      path: options.path,
      declaration: state.declaration,
    });
  }

  async stopAll(): Promise<void> {
    this.leases.clear();
    if (this.leaseSweepTimer !== undefined) {
      this.clearTimeoutFn(this.leaseSweepTimer);
      this.leaseSweepTimer = undefined;
    }
    this.stopCurrentProcess();
    while (this.pendingTasks.size > 0) {
      await Promise.all([...this.pendingTasks]);
    }
  }

  private currentProjection(previewBasePath?: string): ArtifactProjection {
    const state = this.state;
    return state === undefined
      ? this.lastProjection
      : projectionWithState({
          declaration: state.declaration,
          state,
          ...(previewBasePath === undefined ? {} : { previewBasePath }),
        });
  }

  private ensurePreview(workspaceRoot: string): LiveArtifactDeclaration {
    const current = this.state;
    if (this.workspaceUpdating && current !== undefined) {
      return current.declaration;
    }
    if (
      current !== undefined &&
      (current.status === "starting" || current.status === "ready" || current.status === "failed")
    ) {
      return current.declaration;
    }
    const declaration = current?.declaration ?? this.declaration;
    if (declaration !== undefined) {
      return this.applyDeclaration(workspaceRoot, declaration, true);
    }

    return this.refreshDeclaration(workspaceRoot, true);
  }

  private refreshDeclaration(
    workspaceRoot: string,
    activate: boolean,
    notify = true,
  ): LiveArtifactDeclaration {
    const declaration = readLiveArtifactDeclaration({ workspaceRoot });
    this.declaration = declaration;
    return this.applyDeclaration(workspaceRoot, declaration, activate, notify);
  }

  private applyDeclaration(
    workspaceRoot: string,
    declaration: LiveArtifactDeclaration,
    activate: boolean,
    notify = true,
  ): LiveArtifactDeclaration {
    if (this.state !== undefined) {
      this.stopCurrentProcess();
      this.state = undefined;
    }
    if (declaration.status !== "declared") {
      this.lastProjection = declaration.projection;
      if (notify) {
        this.onStatusChange();
      }
      return declaration;
    }
    if (!activate) {
      const state = this.createIdleState(declaration);
      this.state = state;
      this.lastProjection = projectionWithState({ declaration, state });
      if (notify) {
        this.onStatusChange();
      }
      return declaration;
    }
    if (declaration.runtime.kind === "server") {
      this.startProcess(workspaceRoot, declaration as ServerDeclaration);
      return declaration;
    }

    const generation = this.nextGeneration();
    const state: PreviewState = {
      generation,
      declaration,
      entryPath: declaration.runtime.entry_path,
      cwdPath: "",
      status: "ready",
      child: undefined,
      processRuntime: undefined,
      port: undefined,
      launchAttempt: 0,
      errorMessage: undefined,
      diagnostics: new ArtifactDiagnosticBuffer(),
    };
    this.state = state;
    this.lastProjection = projectionWithState({ declaration, state });
    this.onStatusChange();
    return declaration;
  }

  private createIdleState(
    declaration: Extract<LiveArtifactDeclaration, { status: "declared" }>,
  ): PreviewState {
    return {
      generation: this.nextGeneration(),
      declaration,
      entryPath: declaration.runtime.entry_path,
      cwdPath: "",
      status: "idle",
      child: undefined,
      processRuntime: undefined,
      port: undefined,
      launchAttempt: 0,
      errorMessage: undefined,
      diagnostics: new ArtifactDiagnosticBuffer(),
    };
  }

  private startProcess(workspaceRoot: string, declaration: ServerDeclaration): void {
    const generation = this.nextGeneration();
    const state: PreviewState = {
      generation,
      declaration,
      entryPath: declaration.runtime.entry_path,
      cwdPath: resolveServerCwd(workspaceRoot, declaration.runtime.cwd_path),
      status: "starting",
      child: undefined,
      processRuntime: undefined,
      port: undefined,
      launchAttempt: 0,
      errorMessage: undefined,
      diagnostics: new ArtifactDiagnosticBuffer(),
    };
    this.state = state;
    this.onStatusChange();
    this.trackTask(this.launchProcess(state));
  }

  private async launchProcess(state: PreviewState): Promise<void> {
    if (this.state !== state || state.status !== "starting") {
      return;
    }
    state.launchAttempt += 1;
    const runtime = this.createProcessRuntime();
    state.processRuntime = runtime;
    try {
      const port = await this.allocatePort();
      if (this.state !== state || state.status !== "starting") {
        this.cleanupStateRuntime(state, runtime);
        return;
      }
      const plan: ArtifactPreviewProcessPlan = {
        command: "npm",
        args: ["run", "artifact:preview"],
        cwd: state.cwdPath,
        env: createArtifactPreviewEnv({
          sourceEnv: this.baseEnv,
          port,
          runtime,
        }),
        port,
      };
      const child = this.spawnProcess(plan);
      state.port = port;
      state.child = child;
      this.attachProcessListeners(state, child, runtime);
      await this.waitUntilReady(state);
    } catch (error) {
      this.cleanupStateRuntime(state, runtime);
      this.failState(
        state,
        redactAndTruncateText(
          error instanceof Error ? error.message : "Preview process could not start",
          220,
        ),
      );
    }
  }

  private attachProcessListeners(
    state: PreviewState,
    child: ChildProcessWithoutNullStreams,
    runtime: ArtifactProcessRuntime,
  ): void {
    child.stdout.on("data", (chunk: Buffer) => state.diagnostics.append("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => state.diagnostics.append("stderr", chunk));
    child.on("error", (error) => {
      if (state.child === child) {
        this.failState(state, redactAndTruncateText(error.message, 220));
      }
    });
    child.on("close", (code, signal) => {
      if (this.state !== state || state.child !== child || state.status === "idle") {
        this.cleanupStateRuntime(state, runtime);
        return;
      }
      state.child = undefined;
      state.port = undefined;
      this.cleanupStateRuntime(state, runtime);

      const diagnostic = state.diagnostics.read();
      if (
        state.status === "starting" &&
        state.launchAttempt < MAX_PORT_LAUNCH_ATTEMPTS &&
        /EADDRINUSE/iu.test(diagnostic.text)
      ) {
        state.diagnostics = new ArtifactDiagnosticBuffer();
        this.trackTask(this.launchProcess(state));
        return;
      }

      const reason = code === null ? `signal ${signal ?? "unknown"}` : `exit code ${code}`;
      this.failState(
        state,
        `Preview process exited (${reason})`,
        "artifact_preview_process_stopped",
      );
    });
  }

  private async waitUntilReady(state: PreviewState): Promise<void> {
    const deadline = this.clockMs() + this.readyTimeoutMs;
    while (this.state === state && state.status === "starting" && this.clockMs() < deadline) {
      if (state.port === undefined || !processIsAlive(state.child)) {
        return;
      }
      const probe = await this.probeReadyEntry(state);
      if (this.state !== state || state.status !== "starting") {
        return;
      }
      if (probe.kind === "ready") {
        state.status = "ready";
        state.errorMessage = undefined;
        delete state.errorCode;
        this.onStatusChange();
        return;
      }
      if (probe.kind === "invalid") {
        this.failState(state, probe.message, "artifact_preview_entry_invalid");
        return;
      }
      await new Promise<void>((resolveDelay) => {
        const timer = this.setTimeoutFn(resolveDelay, this.readyProbeIntervalMs);
        unrefTimer(timer);
      });
    }

    if (this.state === state && state.status === "starting") {
      this.failState(
        state,
        "Preview did not become ready in time",
        "artifact_preview_ready_timeout",
      );
    }
  }

  private async probeReadyEntry(state: PreviewState): Promise<ReadyProbeResult> {
    if (state.port === undefined) {
      return { kind: "retry" };
    }
    const entryOrigin = `http://127.0.0.1:${state.port}`;
    let current = new URL(state.entryPath, entryOrigin);
    for (let redirects = 0; redirects <= MAX_READY_REDIRECTS; redirects += 1) {
      const controller = new AbortController();
      const timeout = this.setTimeoutFn(() => controller.abort(), this.readyProbeRequestTimeoutMs);
      unrefTimer(timeout);
      let response: Response;
      try {
        response = await this.fetchImpl(current, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
        });
      } catch {
        return { kind: "retry" };
      } finally {
        this.clearTimeoutFn(timeout);
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location === null || redirects === MAX_READY_REDIRECTS) {
          return { kind: "invalid", message: "Preview entry returned an invalid redirect" };
        }
        const redirected = new URL(location, current);
        if (redirected.origin !== entryOrigin) {
          return {
            kind: "invalid",
            message: "Preview entry redirected outside its managed instance",
          };
        }
        current = redirected;
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        return {
          kind: "invalid",
          message: `Preview entry returned HTTP ${response.status}`,
        };
      }

      try {
        const content = await readBoundedResponseBody(response, this.responseBodyLimitBytes);
        const mediaType = response.headers.get("content-type")?.toLowerCase() ?? "";
        if (!mediaType.includes("text/html") && !responseLooksLikeHtml(content)) {
          return {
            kind: "invalid",
            message: "Preview entry did not return renderable HTML",
          };
        }
      } catch (error) {
        return {
          kind: "invalid",
          message: error instanceof Error ? error.message : "Preview entry response is invalid",
        };
      }
      return { kind: "ready" };
    }

    return { kind: "invalid", message: "Preview entry redirected too many times" };
  }

  private pruneExpiredLeases(nowMs: number): void {
    for (const [viewerId, renewedAtMs] of this.leases) {
      if (nowMs - renewedAtMs >= this.idleStopTtlMs) {
        this.leases.delete(viewerId);
      }
    }
  }

  private scheduleLeaseSweep(nowMs = this.clockMs()): void {
    if (this.leaseSweepTimer !== undefined) {
      this.clearTimeoutFn(this.leaseSweepTimer);
      this.leaseSweepTimer = undefined;
    }
    if (this.leases.size === 0) {
      return;
    }

    let earliestExpiryMs = Number.POSITIVE_INFINITY;
    for (const renewedAtMs of this.leases.values()) {
      earliestExpiryMs = Math.min(earliestExpiryMs, renewedAtMs + this.idleStopTtlMs);
    }
    this.leaseSweepTimer = this.setTimeoutFn(
      () => {
        this.leaseSweepTimer = undefined;
        const sweepAtMs = this.clockMs();
        this.pruneExpiredLeases(sweepAtMs);
        if (this.leases.size === 0) {
          if (this.state?.status !== "failed") {
            this.stopCurrentProcess();
          }
          return;
        }
        this.scheduleLeaseSweep(sweepAtMs);
      },
      Math.max(0, earliestExpiryMs - nowMs),
    );
    unrefTimer(this.leaseSweepTimer);
  }

  private stopCurrentProcess(): void {
    const state = this.state;
    if (state === undefined || state.status === "idle") {
      return;
    }
    this.disposeStateProcess(state);
    state.status = "idle";
    state.errorMessage = undefined;
    delete state.errorCode;
    this.onStatusChange();
  }

  private failState(
    state: PreviewState,
    message: string,
    code = "artifact_preview_start_failed",
  ): void {
    if (this.state !== state || state.status === "idle") {
      return;
    }
    state.status = "failed";
    state.errorCode = code;
    state.errorMessage = redactAndTruncateText(message, 220);
    this.disposeStateProcess(state);
    this.onStatusChange();
  }

  private disposeStateProcess(state: PreviewState): void {
    const child = state.child;
    const runtime = state.processRuntime;
    state.child = undefined;
    state.processRuntime = undefined;
    state.port = undefined;
    if (child === undefined) {
      if (runtime !== undefined) {
        this.cleanupProcessRuntime(runtime);
      }
      return;
    }

    this.trackTask(
      this.terminateProcess(child).finally(() => {
        if (runtime !== undefined) {
          this.cleanupProcessRuntime(runtime);
        }
      }),
    );
  }

  private cleanupStateRuntime(state: PreviewState, runtime: ArtifactProcessRuntime): void {
    if (state.processRuntime !== runtime) {
      return;
    }
    state.processRuntime = undefined;
    this.cleanupProcessRuntime(runtime);
  }

  private trackTask(task: Promise<void>): void {
    this.pendingTasks.add(task);
    void task.finally(() => this.pendingTasks.delete(task));
  }

  private nextGeneration(): string {
    this.nextGenerationSequence += 1;
    return `artifact_preview_${this.nextGenerationSequence}`;
  }
}

export type { ArtifactPreviewProcessPlan } from "./process-boundary.js";
export const ARTIFACT_PREVIEW_DEFAULT_BASE_PATH = ARTIFACT_PREVIEW_BASE_PATH;
