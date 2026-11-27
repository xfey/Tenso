import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export type HostWebStaticOptions = {
  root: string;
};

const BLOCKED_SPA_FALLBACK_PREFIXES = [
  "/api",
  "/health",
  "/host-local",
  "/local-console",
  "/assets",
  "/internal",
] as const;

function requestPath(request: FastifyRequest): string {
  const queryIndex = request.url.indexOf("?");
  return queryIndex === -1 ? request.url : request.url.slice(0, queryIndex);
}

function shouldServeSpaFallback(path: string): boolean {
  return !BLOCKED_SPA_FALLBACK_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

function sendIndex(reply: FastifyReply, indexHtml: string): void {
  void reply
    .header("content-type", "text/html; charset=utf-8")
    .header("cache-control", "no-cache")
    .send(indexHtml);
}

export function registerHostWebStaticRoutes(
  app: FastifyInstance,
  options: HostWebStaticOptions,
): void {
  const indexPath = join(options.root, "index.html");
  const assetsRoot = join(options.root, "assets");
  if (!existsSync(indexPath)) {
    throw new Error(`Web static index was not found at ${indexPath}`);
  }
  if (!existsSync(assetsRoot)) {
    throw new Error(`Web static assets directory was not found at ${assetsRoot}`);
  }

  const indexHtml = readFileSync(indexPath, "utf8");

  void app.register(fastifyStatic, {
    root: assetsRoot,
    prefix: "/assets/",
    decorateReply: false,
  });

  app.get("/*", (request, reply) => {
    if (!shouldServeSpaFallback(requestPath(request))) {
      void reply
        .header("cache-control", "no-store")
        .status(404)
        .send({
          error: {
            code: "not_found",
            message: "Route was not found",
            retryable: false,
          },
        });
      return;
    }

    sendIndex(reply, indexHtml);
  });
}

export function resolvePackagedWebStaticRoot(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (env.TUTTI_WEB_STATIC_ROOT !== undefined && env.TUTTI_WEB_STATIC_ROOT.trim() !== "") {
    return resolve(env.TUTTI_WEB_STATIC_ROOT);
  }

  const packagedRoot = fileURLToPath(new URL("../../../web", import.meta.url));
  if (existsSync(join(packagedRoot, "index.html"))) {
    return packagedRoot;
  }

  const workspaceWebDist = fileURLToPath(new URL("../../../../web/dist", import.meta.url));
  return existsSync(join(workspaceWebDist, "index.html")) ? workspaceWebDist : undefined;
}
