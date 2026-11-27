import { serializeRuntimeErrorLog, serializeRuntimeLogLine } from "@tutti/shared/utils";

import { createHostServer } from "./server-shell/http/create-server.js";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4371;

function readPort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid TUTTI_HOST_ENDPOINT_PORT: ${value}`);
  }

  return parsed;
}

try {
  const app = createHostServer();
  const host = process.env.TUTTI_HOST_ENDPOINT_HOST ?? DEFAULT_HOST;
  const port = readPort(process.env.TUTTI_HOST_ENDPOINT_PORT, DEFAULT_PORT);

  await app.listen({ host, port });
} catch (error) {
  process.stderr.write(
    `${serializeRuntimeLogLine({
      level: "error",
      service: "tutti-host",
      component: "runtime",
      message: "Host server startup failed",
      fields: { err: serializeRuntimeErrorLog(error) },
      now: () => new Date(),
    })}\n`,
  );
  process.exitCode = 1;
}
