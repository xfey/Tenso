import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { createHostConnectionRef, createProjectId, createRelayProjectRef } from "@tutti/shared/ids";
import {
  RelayHostControlClientError,
  type RegisterRelayHostConnectionOptions,
  type RegisterRelayHostConnectionResponse,
} from "@tutti/relay-client";
import { ensureMachineProjectBinding, writeFeishuOwnerAccountHandoff } from "./machine-local.js";
import { registerHostWithRelay } from "./relay-registration.js";
import { writeProjectIdentity } from "./project-identity.js";

async function fixture(
  run: (options: Parameters<typeof registerHostWithRelay>[0]) => Promise<void>,
  surface: "standalone" | "feishu" = "standalone",
) {
  const home = mkdtempSync(join(tmpdir(), "tenso-registration-retry-"));
  const workspace = join(home, "workspace");
  mkdirSync(workspace);
  const projectId = createProjectId();
  spawnSync("git", ["init", "-q"], { cwd: workspace });
  writeProjectIdentity(workspace, projectId);
  const local = ensureMachineProjectBinding({
    tuttiHome: home,
    projectId,
    workspaceRoot: workspace,
    surface,
  });
  try {
    await run({
      preparation: {
        tutti_home: home,
        project_id: projectId,
        workspace_root: workspace,
        relay_url: "http://127.0.0.1:4370",
        machine_local: local,
      },
      fetchImpl: fetch,
      registerRelayHostConnection: async () => {
        await Promise.resolve();
        throw new Error("unexpected");
      },
      serverVersion: "fixture",
      joinTokenMode: "reuse_active",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
function accepted(o: RegisterRelayHostConnectionOptions): RegisterRelayHostConnectionResponse {
  const project = createRelayProjectRef();
  return {
    command_id: o.commandId!,
    disposition: { kind: "registered" },
    result: {
      relay_project: {
        relay_project_ref: project,
        display_name: "fixture",
        host_status: "online",
        ...(o.surfaceProfile ? { surface_profile: o.surfaceProfile } : {}),
      },
      host_connection: {
        host_connection_ref: createHostConnectionRef(),
        relay_project_ref: project,
        status: "registered",
        heartbeat_interval_ms: 15_000,
        tunnel_url: "ws://127.0.0.1/tunnel",
        connected_at: new Date().toISOString(),
      },
      host_connection_token: "fixture-connection-token",
    },
  };
}
describe("bounded registration recovery", () => {
  it("reuses the exact command through transient errors and replaces it only after confirmed replay", async () => {
    await fixture(async (o) => {
      const calls: RegisterRelayHostConnectionOptions[] = [];
      o.registerRelayHostConnection = async (request) => {
        await Promise.resolve();
        calls.push({ ...request });
        if (calls.length === 1)
          throw new RelayHostControlClientError("relay_unavailable", "connection reset", true);
        if (calls.length === 2)
          return { command_id: request.commandId!, disposition: { kind: "registered" } };
        return accepted(request);
      };
      expect((await registerHostWithRelay(o)).hostConnectionToken).toBe("fixture-connection-token");
      expect(calls).toHaveLength(3);
      expect(calls[0]?.commandId).toBe(calls[1]?.commandId);
      expect(calls[0]?.issuedAt).toEqual(calls[1]?.issuedAt);
      expect(calls[2]?.commandId).not.toBe(calls[1]?.commandId);
    });
  }, 15_000);
  it("does not retry authorization rejection", async () => {
    await fixture(async (o) => {
      let calls = 0;
      o.registerRelayHostConnection = async () => {
        await Promise.resolve();
        calls++;
        throw new RelayHostControlClientError("relay_registration_failed", "forbidden", false, 403);
      };
      await expect(registerHostWithRelay(o)).rejects.toMatchObject({ statusCode: 403 });
      expect(calls).toBe(1);
    });
  });
  it("cancels during backoff without another registration", async () => {
    await fixture(async (o) => {
      const controller = new AbortController();
      o.signal = controller.signal;
      let calls = 0;
      o.registerRelayHostConnection = async () => {
        await Promise.resolve();
        calls++;
        throw new RelayHostControlClientError("relay_unavailable", "network", true);
      };
      const result = registerHostWithRelay(o);
      const assertion = expect(result).rejects.toMatchObject({ name: "AbortError" });
      await sleep(30);
      controller.abort();
      await assertion;
      expect(calls).toBe(1);
    });
  });
});

it("never resends a consumed Feishu handoff after confirmed replay", async () => {
  await fixture(async (o) => {
    writeFeishuOwnerAccountHandoff({
      tuttiHome: o.preparation.tutti_home,
      projectId: o.preparation.project_id,
      token: "fixture-handoff-012345678901234567890123456789",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    let count = 0;
    o.registerRelayHostConnection = async (request) => {
      await Promise.resolve();
      count++;
      if (count === 1) {
        expect(request.accountHandoffToken).toBeDefined();
        return { command_id: request.commandId!, disposition: { kind: "registered" } };
      }
      expect(request.accountHandoffToken).toBeUndefined();
      return accepted(request);
    };
    await registerHostWithRelay(o);
    expect(count).toBe(2);
  }, "feishu");
});
it("bounds transient registration failures to five attempts", async () => {
  await fixture(async (o) => {
    let count = 0;
    o.registerRelayHostConnection = async () => {
      await Promise.resolve();
      count++;
      throw new RelayHostControlClientError("relay_unavailable", "network", true);
    };
    await expect(registerHostWithRelay(o)).rejects.toMatchObject({ code: "relay_unavailable" });
    expect(count).toBe(5);
  });
}, 25_000);
