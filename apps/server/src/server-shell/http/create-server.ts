import fastify from "fastify";
import type { FastifyInstance } from "fastify";

import { createRedactedLoggerOptions } from "./logger.js";
import { registerHostHealthRoute } from "./routes/health.js";
import {
  registerHostLocalControlRoutes,
  type HostLocalControlOptions,
} from "./routes/local-control.js";
import {
  registerHostProjectApiRoutes,
  type HostProjectApiRouteOptions,
} from "./routes/project-api.js";
import { AgentContextTokenRegistry, registerAgentContextRoutes } from "./routes/agent-context.js";
import { registerHostWebStaticRoutes, type HostWebStaticOptions } from "./static-web.js";
import { registerApiErrorHandler } from "./validation.js";
import type { ExternalReferenceAccess } from "../../reference-access/service.js";

export type HostServerOptions = {
  agentContext?:
    | false
    | {
        tokenRegistry?: AgentContextTokenRegistry;
        externalReferences?: ExternalReferenceAccess;
      };
  health?: {
    readiness?: {
      relay?: () => "not_connected" | "connected";
      store?: () => "not_configured" | "ready";
    };
  };
  logger?: false | { file?: string };
  lifecycle?: {
    close: () => void | Promise<void>;
  };
  localControl?: HostLocalControlOptions;
  now?: () => Date;
  projectApi?: false | HostProjectApiRouteOptions;
  serviceVersion?: string;
  webStatic?: false | HostWebStaticOptions;
};

export function createHostServer(options: HostServerOptions = {}): FastifyInstance {
  const app = fastify({
    logger:
      options.logger === false ? false : createRedactedLoggerOptions("tutti-host", options.logger),
    // In particular, validating text messages must not strip artifact feedback payloads.
    ajv: { customOptions: { removeAdditional: false } },
  });

  registerApiErrorHandler(app);
  registerHostHealthRoute(app, {
    ...(options.health?.readiness === undefined ? {} : { readiness: options.health.readiness }),
    now: options.now ?? (() => new Date()),
    serviceVersion: options.serviceVersion ?? "0.0.0",
  });
  if (options.localControl !== undefined) {
    registerHostLocalControlRoutes(app, options.localControl);
  }
  if (options.projectApi !== undefined && options.projectApi !== false) {
    const projectApiOptions = options.projectApi;
    registerHostProjectApiRoutes(app, projectApiOptions);
    if (options.lifecycle === undefined) {
      app.addHook("onClose", async () => {
        await projectApiOptions.controlPlane?.dispose();
      });
    }
    if (options.agentContext !== false) {
      registerAgentContextRoutes(app, {
        ...(options.agentContext?.externalReferences === undefined
          ? {}
          : { externalReferences: options.agentContext.externalReferences }),
        project: projectApiOptions.project,
        ...(projectApiOptions.store === undefined ? {} : { store: projectApiOptions.store }),
        ...(projectApiOptions.workspaceOps === undefined
          ? {}
          : { workspaceOps: projectApiOptions.workspaceOps }),
        ...(projectApiOptions.tuttiHome === undefined
          ? {}
          : { tuttiHome: projectApiOptions.tuttiHome }),
        ...(options.now === undefined ? {} : { now: options.now }),
        tokenRegistry:
          options.agentContext?.tokenRegistry ??
          new AgentContextTokenRegistry({
            ...(options.now === undefined ? {} : { now: options.now }),
          }),
      });
    }
  }
  if (options.lifecycle !== undefined) {
    app.addHook("onClose", async () => {
      await options.lifecycle?.close();
    });
  }
  if (options.webStatic !== undefined && options.webStatic !== false) {
    registerHostWebStaticRoutes(app, options.webStatic);
  }

  return app;
}
