import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";

import { resolveTuttiHome } from "../../providers/openai/index.js";
import {
  ensureLocalConsole,
  readLocalConsoleServiceStatus,
} from "../local-console/managed-console.js";
import {
  readLocalConsoleRuntimeEndpoint,
  type ReadableLocalConsoleRuntimeEndpoint,
} from "../local-console/runtime-endpoint.js";
import { executeDesktopOpenIntent, parseTuttiDesktopUrl } from "../desktop-integration/index.js";
import { resolveRelayUrl } from "../cli/launch.js";
import { parseDesktopRequest } from "./protocol.js";
import type { DesktopResult } from "./session.js";
import { retireOwnedNpmLauncher } from "./installation.js";

async function control(
  endpoint: ReadableLocalConsoleRuntimeEndpoint,
  path: string,
  body?: unknown,
) {
  const response = await fetch(`${endpoint.base_url}/local-console/v1/control/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${endpoint.control_token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok)
    throw new Error(
      response.status === 404 ? "previous_installation_running" : "service_unavailable",
    );
  return (await response.json()) as DesktopResult;
}

export async function runDesktopRuntimeBridge(): Promise<void> {
  const cwd = dirname(resolve(process.argv[1]!));
  const tuttiHome = resolveTuttiHome(process.env.TUTTI_HOME, cwd);
  let booted = false;
  let consoleInstance: string | undefined;
  let inputBytes = 0;
  process.stdin.on("data", (chunk: Buffer) => {
    inputBytes += chunk.length;
    if (inputBytes > 64 * 1024) process.exit(1);
  });
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    inputBytes = 0;
    let id = 0;
    try {
      const request = parseDesktopRequest(line);
      id = request.id;
      const intent = request.action === "protocol" ? parseTuttiDesktopUrl(request.url) : undefined;
      let openUrl: string | undefined;
      let result: DesktopResult = { status: "ready" };
      const current = readLocalConsoleRuntimeEndpoint(tuttiHome);
      if (request.action === "quit" && current === null) result = { status: "stopped" };
      else if (request.action === "status" && current === null)
        result = { status: "blocked", reason: "recovery_required" };
      else if (request.action === "quit" || request.action === "status") {
        result = await control(current!, "desktop-session", {
          action: request.action === "quit" ? "exit" : "status",
        });
      } else {
        if (!booted && current !== null) {
          const status = await readLocalConsoleServiceStatus({ cwd });
          if (status.status === "running" && status.update_required) {
            const stopped = await control(current, "idle-shutdown");
            if (stopped.status === "blocked") {
              process.stdout.write(JSON.stringify({ id, ...stopped }) + "\n");
              continue;
            }
          }
        }
        process.stdout.write(
          JSON.stringify({ id, status: "progress", stage: "starting_service" }) + "\n",
        );
        const access = await ensureLocalConsole({ cwd, source: "desktop" });
        process.stdout.write(
          JSON.stringify({ id, status: "progress", stage: "restoring_projects" }) + "\n",
        );
        if (!booted || consoleInstance !== access.endpoint.instance_id) {
          result = await control(access.endpoint, "desktop-session", {
            action: "restore_background",
          });
          booted = result.status === "ready";
          consoleInstance = booted ? access.endpoint.instance_id : undefined;
          if (booted) retireOwnedNpmLauncher(tuttiHome);
        }
        if (result.status === "ready") {
          if (request.action === "protocol") {
            await executeDesktopOpenIntent({
              intent: intent!,
              accessUrl: access.url,
              relayUrl: resolveRelayUrl(process.env),
              openBrowser: (url) => {
                openUrl = url;
                return true;
              },
            });
          } else openUrl = access.url;
        }
      }
      process.stdout.write(
        JSON.stringify({ id, ...result, ...(openUrl ? { open_url: openUrl } : {}) }) + "\n",
      );
    } catch (error) {
      const reason =
        error instanceof Error &&
        ["invalid_request", "previous_installation_running"].includes(error.message)
          ? error.message
          : "service_unavailable";
      process.stdout.write(JSON.stringify({ id, status: "error", reason }) + "\n");
    }
  }
}
