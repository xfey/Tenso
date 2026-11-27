import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  readHostLocalPackageUpdateReadiness,
  reconnectHostLocalRelay,
} from "./local-control-client.js";
import type { MachineRuntimeEndpointRecord } from "./machine-local.js";

function endpoint(): MachineRuntimeEndpointRecord {
  return {
    project_id: createProjectId(),
    pid: 1234,
    base_url: "http://127.0.0.1:4371",
    token: "runtime-token",
    workspace_root: "/redacted/workspace",
    updated_at: "2026-07-17T00:00:00.000Z",
  };
}

describe("host local control client", () => {
  it("reads package update readiness and maps an older Host route to unsupported", async () => {
    const requests: string[] = [];
    await expect(
      readHostLocalPackageUpdateReadiness({
        endpoint: endpoint(),
        fetchImpl: (input) => {
          requests.push(String(input));
          return Promise.resolve(Response.json({ status: "ready" }));
        },
      }),
    ).resolves.toBe("ready");
    await expect(
      readHostLocalPackageUpdateReadiness({
        endpoint: endpoint(),
        fetchImpl: () => Promise.resolve(new Response(null, { status: 404 })),
      }),
    ).resolves.toBe("unsupported");
    expect(requests).toEqual(["http://127.0.0.1:4371/host-local/v1/package-update-readiness"]);
  });

  it("posts a token-protected bounded Relay reconnect request", async () => {
    const runtimeEndpoint = endpoint();
    let requestedUrl = "";
    let requestedInit: RequestInit | undefined;

    const result = await reconnectHostLocalRelay({
      endpoint: runtimeEndpoint,
      timeoutMs: 1_000,
      fetchImpl: (input, init) => {
        requestedUrl = String(input);
        requestedInit = init;
        return Promise.resolve(
          Response.json({
            project_id: runtimeEndpoint.project_id,
            relay_connection: { status: "connected" },
          }),
        );
      },
    });

    expect(requestedUrl).toBe("http://127.0.0.1:4371/host-local/v1/relay/reconnect");
    expect(requestedInit).toMatchObject({
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: "Bearer runtime-token",
      },
    });
    expect(requestedInit?.signal).toBeInstanceOf(AbortSignal);
    expect(result).toMatchObject({
      project_id: runtimeEndpoint.project_id,
      relay_connection: { status: "connected" },
    });
  });

  it("aborts a reconnect request after its bounded timeout", async () => {
    await expect(
      reconnectHostLocalRelay({
        endpoint: endpoint(),
        timeoutMs: 10,
        fetchImpl: (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                reject(new DOMException("aborted", "AbortError"));
              },
              { once: true },
            );
          }),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
