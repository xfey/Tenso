import type { FastifyInstance } from "fastify";

export type HostHealthRouteOptions = {
  readiness?: {
    relay?: () => "not_connected" | "connected";
    store?: () => "not_configured" | "ready";
  };
  now: () => Date;
  serviceVersion: string;
};

const HostHealthResponseSchema = {
  type: "object",
  required: ["service", "status", "version", "time", "readiness"],
  additionalProperties: false,
  properties: {
    service: { type: "string" },
    status: { type: "string", enum: ["ok"] },
    version: { type: "string" },
    time: { type: "string" },
    readiness: {
      type: "object",
      required: ["api", "store", "relay"],
      additionalProperties: false,
      properties: {
        api: { type: "string", enum: ["ready"] },
        store: { type: "string", enum: ["not_configured", "ready"] },
        relay: { type: "string", enum: ["not_connected", "connected"] },
      },
    },
  },
} as const;

export function registerHostHealthRoute(
  app: FastifyInstance,
  options: HostHealthRouteOptions,
): void {
  app.get(
    "/health",
    {
      schema: {
        response: {
          200: HostHealthResponseSchema,
        },
      },
    },
    () => ({
      service: "tutti-host",
      status: "ok",
      version: options.serviceVersion,
      time: options.now().toISOString(),
      readiness: {
        api: "ready",
        store: options.readiness?.store?.() ?? "not_configured",
        relay: options.readiness?.relay?.() ?? "not_connected",
      },
    }),
  );
}
