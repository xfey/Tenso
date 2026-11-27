import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { posix } from "node:path";
import { Value } from "@sinclair/typebox/value";
import { HostProjectBadRequestError } from "./errors.js";
import {
  ResultDownloadManager,
  ResultDownloadUnavailableError,
} from "../../../../artifacts/result-downloads.js";

import {
  CompletedResultQuerySchema,
  CompletedResultDownloadStatusSchema,
  RESULT_DOWNLOAD_MAX_BYTES,
  CompletedResultFileQuerySchema,
  GetCompletedResultResponseSchema,
  type CompletedResultQuery,
  type CompletedResultFileQuery,
  GetArtifactsResponseSchema,
  type QueryInvalidateEventPayload,
} from "@tutti/shared/schemas/api";

import {
  ARTIFACT_PREVIEW_REQUEST_BODY_LIMIT_BYTES,
  ARTIFACT_PREVIEW_CSP,
  ArtifactPreviewManager,
  isArtifactPreviewHttpMethod,
} from "../../../../artifacts/index.js";
import { WorkspaceOpsError } from "../../../../workspace-ops/index.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import {
  requireHostProjectSession,
  requireWorkspaceRoot,
  requireProjectStore,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";

import {
  readCompletedResult,
  readCompletedResultFile,
  readCompletedResultFileDescriptor,
} from "../../../../artifacts/completed-results.js";

function artifactInvalidates() {
  return [{ kind: "artifacts" as const }];
}

const ARTIFACT_PREVIEW_ALLOWED_METHODS = "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS";

function previewRequestHeaders(request: FastifyRequest): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") {
      headers[name] = value;
    }
  }
  return headers;
}

function previewRequestBody(body: unknown): Buffer | undefined {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  if (typeof body === "string") {
    return Buffer.from(body, "utf8");
  }
  return Buffer.from(JSON.stringify(body), "utf8");
}

function requireCurrentArtifactGeneration(
  request: FastifyRequest,
  previewGeneration: string,
): void {
  const marker = new URL(request.url, "http://artifact.invalid").searchParams.get("g");
  if (marker !== previewGeneration) {
    throw new WorkspaceOpsError("not_found", "Artifact preview generation is stale");
  }
}

export function registerArtifactsRoutes(
  app: FastifyInstance,
  {
    options,
    workspaceEvents,
  }: {
    options: HostProjectApiRouteOptions;
    workspaceEvents: WorkspaceEventBus;
  },
): ArtifactPreviewManager {
  const downloads =
    options.resolveResultDownload && options.workspaceOps
      ? new ResultDownloadManager({
          resolve: options.resolveResultDownload,
          workspaceRoot: options.workspaceOps.workspaceRoot,
        })
      : undefined;
  app.addHook("onClose", async () => {
    await downloads?.close();
  });
  const downloadFile = (request: FastifyRequest, query: CompletedResultFileQuery) => {
    requireHostProjectSession(request, options);
    if (!downloads) throw new ResultDownloadUnavailableError();
    const file = readCompletedResultFileDescriptor({
      db: requireProjectStore(options).db,
      workspaceRoot: requireWorkspaceRoot(options),
      resultId: query.result_id,
      path: query.path,
    });
    if (file.size > RESULT_DOWNLOAD_MAX_BYTES)
      throw new WorkspaceOpsError("validation_failed", "This file exceeds the 1 GB download limit");
    return { blob_oid: file.oid, size_bytes: file.size, file_name: posix.basename(file.path) };
  };
  const validateDownloadRequest = (
    request: FastifyRequest,
    _reply: FastifyReply,
    done: (error?: Error) => void,
  ) => {
    const valid =
      Value.Check(
        CompletedResultFileQuerySchema,
        request.method === "POST" ? request.body : request.query,
      ) &&
      (request.method !== "POST" || Object.keys(request.query as object).length === 0);
    done(valid ? undefined : new HostProjectBadRequestError("Invalid result download request"));
  };
  app.post<{ Body: CompletedResultFileQuery }>(
    `${HOST_PROJECT_API_BASE_PATH}/artifacts/results/download`,
    {
      preValidation: validateDownloadRequest,
      schema: {
        body: CompletedResultFileQuerySchema,
        response: { 200: CompletedResultDownloadStatusSchema },
      },
    },
    (request, reply) => {
      const file = downloadFile(request, request.body);
      reply.header("cache-control", "no-store");
      return downloads!.prepare(file);
    },
  );
  app.get<{ Querystring: CompletedResultFileQuery }>(
    `${HOST_PROJECT_API_BASE_PATH}/artifacts/results/download`,
    {
      preValidation: validateDownloadRequest,
      schema: {
        querystring: CompletedResultFileQuerySchema,
        response: { 200: CompletedResultDownloadStatusSchema },
      },
    },
    (request, reply) => {
      const file = downloadFile(request, request.query);
      reply.header("cache-control", "no-store");
      return downloads!.status(file);
    },
  );
  app.get<{ Querystring: CompletedResultFileQuery }>(
    `${HOST_PROJECT_API_BASE_PATH}/artifacts/results/download/file`,
    {
      preValidation: validateDownloadRequest,
      schema: { querystring: CompletedResultFileQuerySchema },
    },
    async (request, reply) => {
      const file = downloadFile(request, request.query);
      return reply
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .redirect(await downloads!.download(file), 302);
    },
  );
  const artifactPreviewManager =
    options.artifactPreviewManager ??
    new ArtifactPreviewManager({
      ...options.artifactPreview,
      onStatusChange: () => {
        workspaceEvents.publish<QueryInvalidateEventPayload>({
          event_type: "query.invalidate",
          payload: {
            reason: "bulk_state_change",
            message: "Artifacts changed.",
          },
          invalidates: artifactInvalidates(),
        });
      },
    });
  app.addHook("onClose", async () => {
    await artifactPreviewManager.stopAll();
  });

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/artifacts`,
    {
      schema: {
        response: {
          200: GetArtifactsResponseSchema,
        },
      },
    },
    (request: FastifyRequest) => {
      requireHostProjectSession(request, options);
      return artifactPreviewManager.readProjection({
        workspaceRoot: requireWorkspaceRoot(options),
      });
    },
  );

  app.get<{ Querystring: CompletedResultQuery }>(
    `${HOST_PROJECT_API_BASE_PATH}/artifacts/results`,
    {
      schema: {
        querystring: CompletedResultQuerySchema,
        response: { 200: GetCompletedResultResponseSchema },
      },
    },
    (request, reply) => {
      requireHostProjectSession(request, options);
      void reply.header("cache-control", "no-store");
      const response = readCompletedResult({
        db: requireProjectStore(options).db,
        workspaceRoot: requireWorkspaceRoot(options),
        ...(request.query.result_id ? { resultId: request.query.result_id } : {}),
        ...(request.query.cursor ? { cursor: request.query.cursor } : {}),
        ...(downloads ? { downloadLimitBytes: RESULT_DOWNLOAD_MAX_BYTES } : {}),
      });
      if (response.result && downloads) response.result.download_delivery = "r2";
      return response;
    },
  );
  app.get<{ Querystring: CompletedResultFileQuery }>(
    `${HOST_PROJECT_API_BASE_PATH}/artifacts/results/file`,
    {
      schema: { querystring: CompletedResultFileQuerySchema },
    },
    (request, reply) => {
      requireHostProjectSession(request, options);
      const file = readCompletedResultFile({
        db: requireProjectStore(options).db,
        workspaceRoot: requireWorkspaceRoot(options),
        resultId: request.query.result_id,
        path: request.query.path,
      });
      return reply
        .header("content-type", file.media_type)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header(
          "content-disposition",
          `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", "%27")}`,
        )
        .send(file.content);
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/artifacts/preview/lease`,
    {
      schema: {
        response: {
          204: { type: "null" },
        },
      },
    },
    (request: FastifyRequest<{ Body: unknown }>, reply: FastifyReply) => {
      if (request.body !== undefined) {
        throw new WorkspaceOpsError(
          "bad_request",
          "Artifact preview lease does not accept a request body",
        );
      }
      const session = requireHostProjectSession(request, options);
      artifactPreviewManager.renewLease({
        viewerId: session.client_session.client_session_id,
        workspaceRoot: requireWorkspaceRoot(options),
      });
      void reply.code(204).send();
    },
  );

  app.all(
    "/artifacts/preview/*",
    {
      bodyLimit: ARTIFACT_PREVIEW_REQUEST_BODY_LIMIT_BYTES,
    },
    async (
      request: FastifyRequest<{
        Params: { "*": string };
        Body: unknown;
      }>,
      reply: FastifyReply,
    ) => {
      requireHostProjectSession(request, options);
      const method = request.method.toUpperCase();
      if (!isArtifactPreviewHttpMethod(method)) {
        void reply
          .code(405)
          .header("allow", ARTIFACT_PREVIEW_ALLOWED_METHODS)
          .send("Artifact preview method is not allowed");
        return;
      }
      const workspaceRoot = requireWorkspaceRoot(options);
      const projection = artifactPreviewManager.readProjection();
      if (projection.artifact.status === "declared") {
        requireCurrentArtifactGeneration(request, projection.artifact.preview_generation);
      }
      if (
        projection.artifact.status === "declared" &&
        projection.artifact.artifact.kind === "server"
      ) {
        const queryIndex = request.url.indexOf("?");
        const body = previewRequestBody(request.body);
        const preview = await artifactPreviewManager.fetchServerPreview({
          workspaceRoot,
          path: request.params["*"],
          method,
          ...(queryIndex < 0 ? {} : { query: request.url.slice(queryIndex + 1) }),
          headers: previewRequestHeaders(request),
          ...(body === undefined ? {} : { body }),
        });

        for (const [key, value] of Object.entries(preview.headers)) {
          void reply.header(key, value);
        }
        void reply
          .code(preview.status_code)
          .header("x-content-type-options", "nosniff")
          .header("content-security-policy", ARTIFACT_PREVIEW_CSP)
          .header("cache-control", preview.headers["cache-control"] ?? "no-store")
          .send(preview.content);
        return;
      }

      if (method !== "GET" && method !== "HEAD") {
        void reply
          .code(405)
          .header("allow", "GET, HEAD")
          .send("Static Artifact previews only support GET and HEAD");
        return;
      }

      const queryIndex = request.url.indexOf("?");
      const preview = artifactPreviewManager.readStaticPreview({
        workspaceRoot,
        path: request.params["*"],
        ...(queryIndex < 0 ? {} : { query: request.url.slice(queryIndex + 1) }),
      });

      void reply
        .header("content-type", preview.media_type)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", ARTIFACT_PREVIEW_CSP)
        .header("cache-control", "private, max-age=60")
        .send(preview.content);
    },
  );
  return artifactPreviewManager;
}
