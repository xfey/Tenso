import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  GetViewerAssetRequestSchema,
  GetViewerFileRequestSchema,
  GetViewerFileResponseSchema,
  GetViewerTreeRequestSchema,
  GetViewerTreeResponseSchema,
  type GetViewerAssetRequest,
  type GetViewerFileRequest,
  type GetViewerFileResponse,
  type GetViewerTreeRequest,
  type GetViewerTreeResponse,
} from "@tutti/shared/schemas/api";

import {
  readViewerAsset,
  readViewerFile,
  readViewerTree,
} from "../../../../workspace-ops/index.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import {
  requireHostProjectSession,
  requireViewerAssetCacheRoot,
  requireWorkspaceRoot,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";
import {
  paginateViewerItems,
  toViewerFileProjection,
  toViewerTreeEntryProjection,
} from "./viewer-projections.js";

const ASSET_CACHE_CONTROL = "private, max-age=31536000, immutable";

function assetEtag(asset: Awaited<ReturnType<typeof readViewerAsset>>): string {
  const variantKey =
    asset.variant === "original"
      ? "original"
      : `${asset.variant}:${asset.cache_version ?? "unknown"}`;
  return `"${asset.file.blob_oid}:${variantKey}"`;
}

function requestMatchesEtag(value: string | string[] | undefined, etag: string): boolean {
  if (value === undefined) {
    return false;
  }
  const values = Array.isArray(value) ? value : [value];
  return values.some((entry) =>
    entry
      .split(",")
      .map((part) => part.trim())
      .some((part) => part === "*" || part === etag),
  );
}

export function registerViewerRoutes(
  app: FastifyInstance,
  options: HostProjectApiRouteOptions,
): void {
  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/viewer/tree`,
    {
      schema: {
        querystring: GetViewerTreeRequestSchema,
        response: {
          200: GetViewerTreeResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Querystring: GetViewerTreeRequest;
      }>,
    ): GetViewerTreeResponse => {
      requireHostProjectSession(request, options);
      const tree = readViewerTree({
        workspaceRoot: requireWorkspaceRoot(options),
        ...(request.query.path === undefined ? {} : { path: request.query.path }),
        ...(request.query.depth === undefined ? {} : { depth: request.query.depth }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      const page = paginateViewerItems(
        tree.items.map((entry) => toViewerTreeEntryProjection(entry)),
        request.query,
      );

      return {
        snapshot: tree.snapshot,
        root: toViewerTreeEntryProjection(tree.root),
        items: page.items,
        page: page.page,
      };
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/viewer/files`,
    {
      schema: {
        querystring: GetViewerFileRequestSchema,
        response: {
          200: GetViewerFileResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Querystring: GetViewerFileRequest;
      }>,
    ): GetViewerFileResponse => {
      requireHostProjectSession(request, options);
      const file = readViewerFile({
        workspaceRoot: requireWorkspaceRoot(options),
        path: request.query.path,
        ...(request.query.max_bytes === undefined ? {} : { maxBytes: request.query.max_bytes }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });

      return {
        snapshot: file.snapshot,
        file: toViewerFileProjection(file.file),
        content: file.content,
      };
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/viewer/assets`,
    {
      schema: {
        querystring: GetViewerAssetRequestSchema,
      },
    },
    async (
      request: FastifyRequest<{
        Querystring: GetViewerAssetRequest;
      }>,
      reply: FastifyReply,
    ) => {
      requireHostProjectSession(request, options);
      const asset = await readViewerAsset({
        workspaceRoot: requireWorkspaceRoot(options),
        assetCacheRoot: requireViewerAssetCacheRoot(options),
        path: request.query.path,
        variant: request.query.variant,
        version: request.query.v,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      const etag = assetEtag(asset);
      if (requestMatchesEtag(request.headers["if-none-match"], etag)) {
        void reply
          .code(304)
          .header("etag", etag)
          .header("cache-control", ASSET_CACHE_CONTROL)
          .header("x-content-type-options", "nosniff")
          .send();
        return;
      }

      void reply
        .header("content-type", asset.media_type)
        .header("etag", etag)
        .header("cache-control", ASSET_CACHE_CONTROL)
        .header("x-content-type-options", "nosniff")
        .send(asset.content);
    },
  );
}
