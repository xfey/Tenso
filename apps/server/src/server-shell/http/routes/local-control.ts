import { timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  ProviderConfigProjectionSchema,
  type ProviderConfigProjection,
} from "@tutti/shared/schemas/api";
import type { ProjectId } from "@tutti/shared/ids";
import {
  FeishuSetupProjectionSchema,
  type FeishuSetupProjection,
} from "@tutti/shared/schemas/internal";

export type HostLocalControlOptions = {
  token: string;
  getLaunchStatus?: () => HostLocalLaunchStatus;
  refreshInvite?: () => Promise<HostLocalLaunchStatus>;
  reconnectRelay?: () => Promise<HostLocalLaunchStatus>;
  project?: {
    get: () => HostLocalProjectProjection;
    update: (input: HostLocalProjectBody) => HostLocalProjectProjection;
  };
  providerConfig?: {
    get: () => ProviderConfigProjection;
    configure: (input: HostLocalProviderConfigBody) => Promise<ProviderConfigProjection>;
  };
  getPackageUpdateReadiness?: () => HostLocalPackageUpdateReadiness;
  requestIdleShutdown?: () => HostLocalIdleShutdownDisposition;
  requestShutdown: () => void;
};

export type HostLocalIdleShutdownDisposition = "accepted" | "busy" | "unsupported";
export type HostLocalPackageUpdateReadiness = "ready" | "busy" | "unsupported";

export type HostLocalLaunchStatus = {
  project_id?: ProjectId;
  relay_connection?: {
    status: "connecting" | "connected" | "reconnecting" | "unavailable" | "stopped";
    attempt?: number;
    next_retry_at?: string;
    last_connected_at?: string;
    reason_code?: string;
  };
  relay?: {
    relay_project_ref: string;
    host_connection_ref: string;
    join_url?: string;
    join_url_visibility: "visible_once" | "not_recoverable";
    join_token_expires_at?: string;
    join_token_reusable?: boolean;
    tunnel_url: string;
    connected_at: string;
    feishu_setup?: FeishuSetupProjection;
  };
};

export type HostLocalProviderConfigBody = {
  api_key: string;
  base_url?: string;
  default_model?: string;
};

export type HostLocalProjectProjection = {
  display_name: string;
};

export type HostLocalProjectBody = {
  display_name: string;
};

class HostLocalControlUnauthorizedError extends Error {
  readonly statusCode = 401;
  readonly code = "unauthorized";

  constructor() {
    super("Host local control token is invalid");
    this.name = "HostLocalControlUnauthorizedError";
  }
}

class HostLocalProviderConfigureUnavailableError extends Error {
  readonly statusCode = 404;
  readonly code = "not_found";

  constructor() {
    super("Host local provider configure route is unavailable");
    this.name = "HostLocalProviderConfigureUnavailableError";
  }
}

class HostLocalProjectUnavailableError extends Error {
  readonly statusCode = 404;
  readonly code = "not_found";

  constructor() {
    super("Host local project route is unavailable");
    this.name = "HostLocalProjectUnavailableError";
  }
}

class HostLocalProjectValidationError extends Error {
  readonly statusCode = 422;
  readonly code = "validation_failed";

  constructor(message: string) {
    super(message);
    this.name = "HostLocalProjectValidationError";
  }
}

class HostLocalDrainingError extends Error {
  readonly statusCode = 409;
  readonly code = "conflict";

  constructor() {
    super("Host is draining for a safe restart");
    this.name = "HostLocalDrainingError";
  }
}

const HostLocalShutdownResponseSchema = {
  type: "object",
  required: ["ok"],
  additionalProperties: false,
  properties: {
    ok: { type: "boolean", enum: [true] },
  },
} as const;

const HostLocalIdleShutdownResponseSchema = {
  type: "object",
  required: ["disposition"],
  additionalProperties: false,
  properties: {
    disposition: { type: "string", enum: ["accepted", "busy", "unsupported"] },
  },
} as const;

const HostLocalPackageUpdateReadinessResponseSchema = {
  type: "object",
  required: ["status"],
  additionalProperties: false,
  properties: {
    status: { type: "string", enum: ["ready", "busy", "unsupported"] },
  },
} as const;

const HostLocalProviderConfigBodySchema = {
  type: "object",
  required: ["api_key"],
  additionalProperties: false,
  properties: {
    api_key: { type: "string", minLength: 1 },
    base_url: { type: "string", minLength: 1 },
    default_model: { type: "string", minLength: 1 },
  },
} as const;

const HostLocalProjectBodySchema = {
  type: "object",
  required: ["display_name"],
  additionalProperties: false,
  properties: {
    display_name: { type: "string", minLength: 1, maxLength: 80 },
  },
} as const;

const HostLocalProjectResponseSchema = {
  type: "object",
  required: ["display_name"],
  additionalProperties: false,
  properties: {
    display_name: { type: "string", minLength: 1, maxLength: 80 },
  },
} as const;

const HostLocalProviderConfigResponseSchema = ProviderConfigProjectionSchema;

const HostLocalLaunchStatusResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    project_id: { type: "string" },
    relay_connection: {
      type: "object",
      required: ["status"],
      additionalProperties: false,
      properties: {
        status: {
          type: "string",
          enum: ["connecting", "connected", "reconnecting", "unavailable", "stopped"],
        },
        attempt: { type: "integer", minimum: 0 },
        next_retry_at: { type: "string" },
        last_connected_at: { type: "string" },
        reason_code: { type: "string" },
      },
    },
    relay: {
      type: "object",
      required: [
        "relay_project_ref",
        "host_connection_ref",
        "join_url_visibility",
        "tunnel_url",
        "connected_at",
      ],
      additionalProperties: false,
      properties: {
        relay_project_ref: { type: "string" },
        host_connection_ref: { type: "string" },
        join_url: { type: "string" },
        join_url_visibility: { type: "string", enum: ["visible_once", "not_recoverable"] },
        join_token_expires_at: { type: "string" },
        join_token_reusable: { type: "boolean" },
        tunnel_url: { type: "string" },
        connected_at: { type: "string" },
        feishu_setup: FeishuSetupProjectionSchema,
      },
    },
  },
} as const;

function headerToString(value: string | readonly string[] | undefined): string | undefined {
  if (typeof value === "string" || value === undefined) {
    return value;
  }

  return value[0];
}

function readBearerToken(authorization: string | readonly string[] | undefined): string | null {
  const header = headerToString(authorization);
  if (header === undefined) {
    return null;
  }

  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1] ?? null;
}

function tokenEquals(actual: string | null, expected: string): boolean {
  if (actual === null || actual.length === 0 || expected.length === 0) {
    return false;
  }

  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return timingSafeEqual(actualBuffer, expectedBuffer);
}

function normalizeProjectBody(input: HostLocalProjectBody): HostLocalProjectBody {
  const displayName = input.display_name.trim();
  if (displayName.length === 0) {
    throw new HostLocalProjectValidationError("Project display name is required");
  }
  if (displayName.length > 80) {
    throw new HostLocalProjectValidationError("Project display name must be 80 characters or less");
  }

  return { display_name: displayName };
}

export function registerHostLocalControlRoutes(
  app: FastifyInstance,
  options: HostLocalControlOptions,
): void {
  const mutationTracked = Symbol("hostLocalMutationTracked");
  const shutdownPath = "/host-local/v1/shutdown";
  const idleShutdownPath = "/host-local/v1/shutdown-if-idle";
  let activeMutations = 0;
  let draining = false;

  function releaseTrackedMutation(request: FastifyRequest): void {
    const trackedRequest = request as FastifyRequest & { [mutationTracked]?: boolean };
    if (trackedRequest[mutationTracked] !== true) {
      return;
    }
    trackedRequest[mutationTracked] = false;
    activeMutations = Math.max(0, activeMutations - 1);
  }

  app.addHook("onRequest", (request, _reply, done) => {
    const path = request.url.split("?", 1)[0];
    const mutation =
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      request.method !== "OPTIONS" &&
      path !== shutdownPath &&
      path !== idleShutdownPath;
    if (!mutation) {
      done();
      return;
    }
    if (draining) {
      done(new HostLocalDrainingError());
      return;
    }

    activeMutations += 1;
    Object.assign(request, { [mutationTracked]: true });
    done();
  });

  app.addHook("onResponse", (request, _reply, done) => {
    releaseTrackedMutation(request);
    done();
  });

  app.addHook("onRequestAbort", (request, done) => {
    releaseTrackedMutation(request);
    done();
  });

  function requireLocalToken(authorization: string | readonly string[] | undefined): void {
    const token = readBearerToken(authorization);
    if (!tokenEquals(token, options.token)) {
      throw new HostLocalControlUnauthorizedError();
    }
  }

  function packageUpdateReadiness(): HostLocalPackageUpdateReadiness {
    if (draining || activeMutations > 0) {
      return "busy";
    }
    return options.getPackageUpdateReadiness?.() ?? "unsupported";
  }

  app.get(
    "/host-local/v1/launch-status",
    {
      schema: {
        response: {
          200: HostLocalLaunchStatusResponseSchema,
        },
      },
    },
    (request) => {
      requireLocalToken(request.headers.authorization);

      return options.getLaunchStatus?.() ?? {};
    },
  );

  app.get(
    "/host-local/v1/package-update-readiness",
    {
      schema: {
        response: {
          200: HostLocalPackageUpdateReadinessResponseSchema,
        },
      },
    },
    (request) => {
      requireLocalToken(request.headers.authorization);
      return { status: packageUpdateReadiness() };
    },
  );

  app.post(
    "/host-local/v1/relay/reconnect",
    {
      schema: {
        response: {
          200: HostLocalLaunchStatusResponseSchema,
        },
      },
    },
    async (request) => {
      requireLocalToken(request.headers.authorization);
      if (options.reconnectRelay === undefined) {
        return options.getLaunchStatus?.() ?? {};
      }

      return await options.reconnectRelay();
    },
  );

  app.post(
    "/host-local/v1/invite/rotate",
    {
      schema: {
        response: {
          200: HostLocalLaunchStatusResponseSchema,
        },
      },
    },
    async (request) => {
      requireLocalToken(request.headers.authorization);
      if (options.refreshInvite === undefined) {
        return options.getLaunchStatus?.() ?? {};
      }

      return await options.refreshInvite();
    },
  );

  app.get(
    "/host-local/v1/provider/config",
    {
      schema: {
        response: {
          200: HostLocalProviderConfigResponseSchema,
        },
      },
    },
    (request) => {
      requireLocalToken(request.headers.authorization);
      if (options.providerConfig === undefined) {
        throw new HostLocalProviderConfigureUnavailableError();
      }

      return options.providerConfig.get();
    },
  );

  app.post(
    "/host-local/v1/provider/config",
    {
      schema: {
        body: HostLocalProviderConfigBodySchema,
        response: {
          200: HostLocalProviderConfigResponseSchema,
        },
      },
    },
    async (request: FastifyRequest<{ Body: HostLocalProviderConfigBody }>) => {
      requireLocalToken(request.headers.authorization);
      if (options.providerConfig === undefined) {
        throw new HostLocalProviderConfigureUnavailableError();
      }

      return await options.providerConfig.configure(request.body);
    },
  );

  app.get(
    "/host-local/v1/project",
    {
      schema: {
        response: {
          200: HostLocalProjectResponseSchema,
        },
      },
    },
    (request) => {
      requireLocalToken(request.headers.authorization);
      if (options.project === undefined) {
        throw new HostLocalProjectUnavailableError();
      }

      return options.project.get();
    },
  );

  app.post(
    "/host-local/v1/project",
    {
      schema: {
        body: HostLocalProjectBodySchema,
        response: {
          200: HostLocalProjectResponseSchema,
        },
      },
    },
    (request: FastifyRequest<{ Body: HostLocalProjectBody }>) => {
      requireLocalToken(request.headers.authorization);
      if (options.project === undefined) {
        throw new HostLocalProjectUnavailableError();
      }

      return options.project.update(normalizeProjectBody(request.body));
    },
  );

  app.post(
    idleShutdownPath,
    {
      schema: {
        response: {
          200: HostLocalIdleShutdownResponseSchema,
        },
      },
    },
    (request) => {
      requireLocalToken(request.headers.authorization);
      if (draining) {
        return { disposition: "accepted" as const };
      }
      if (activeMutations > 0) {
        return { disposition: "busy" as const };
      }

      const disposition = options.requestIdleShutdown?.() ?? "unsupported";
      if (disposition === "accepted") {
        draining = true;
        setImmediate(options.requestShutdown);
      }
      return { disposition };
    },
  );

  app.post(
    shutdownPath,
    {
      schema: {
        response: {
          202: HostLocalShutdownResponseSchema,
        },
      },
    },
    (request, reply) => {
      requireLocalToken(request.headers.authorization);

      setImmediate(options.requestShutdown);
      void reply.code(202);
      return { ok: true };
    },
  );
}
