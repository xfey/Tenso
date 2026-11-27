import {
  serializeRuntimeErrorLog,
  serializeRuntimeRequestLog,
  serializeRuntimeResponseLog,
  type RuntimeSerializedErrorLog,
} from "@tutti/shared/utils";
import type { FastifyError, FastifyServerOptions } from "fastify";

export const serializeRequestLog = serializeRuntimeRequestLog;
export const serializeResponseLog = serializeRuntimeResponseLog;

export function serializeErrorLog(error: FastifyError): RuntimeSerializedErrorLog {
  return serializeRuntimeErrorLog(error);
}

export function createRedactedLoggerOptions(
  service: string,
  options: { file?: string } = {},
): Exclude<FastifyServerOptions["logger"], undefined> {
  return {
    level: "info",
    messageKey: "message",
    base: { service, component: "http" },
    ...(options.file === undefined ? {} : { file: options.file }),
    serializers: {
      req: serializeRequestLog,
      res: serializeResponseLog,
      err: serializeErrorLog,
    },
  };
}
