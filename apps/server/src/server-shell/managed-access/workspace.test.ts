import * as managedHost from "../cli/managed-host.js";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createHostConnectionRef,
  createIdempotencyKey,
  createPrefixedId,
  createProjectId,
  createRelayAccountRef,
  createRelayProjectRef,
  ID_PREFIXES,
} from "@tutti/shared/ids";
import type { HostDelegationProjection } from "@tutti/shared/schemas/internal";
import { NativeManagedState, findNativeManagedProject } from "./state.js";
import { Phase5ControlPlane } from "../../control-plane/index.js";
import { startForegroundHostServer } from "../cli/host-server-runtime.js";
import { createHostServer } from "../http/create-server.js";
import { acquireManagedWorkspaceLease, materializeManagedWorkspace } from "./workspace.js";
import {
  ensureMachineProjectBinding,
  getHostRegistrationSecretPath,
  readHostRegistrationSecret,
  readMachineProjectBinding,
  updateMachineProjectRelayBinding,
  writeMachineRuntimeEndpoint,
  deleteMachineRuntimeEndpoint,
} from "../cli/machine-local.js";
import { switchManagedProjectToByok } from "./provider-switch.js";
import { readProjectModelAccess } from "./project-provider.js";
import { LocalConsoleProjectService } from "../local-console/project-service.js";
import { readOpenAiProviderConfigProjection } from "../../providers/openai/provider-config.js";
import { openCodexDurableSession } from "../../providers/openai/app-server/session-store.js";
import {
  registerHostWithRelay,
  type RelayHostConnectionRegistrar,
} from "../cli/relay-registration.js";
import { readProjectIdentity, writeProjectIdentity } from "../cli/project-identity.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const now = new Date("2026-09-14T00:00:00.000Z");
const origin = "https://relay.example.test";
const byokInput = {
  apiKey: "test-only-custom-endpoint-key",
  apiBaseUrl: "https://models.example.test/v1",
  defaultModel: "model-test",
};
const validProvider = () =>
  Promise.resolve({
    kind: "ok" as const,
    default_model: byokInput.defaultModel,
    validated_at: now.toISOString(),
  });
function fixture(surface: "standalone" | "feishu" = "feishu") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-managed-workspace-")));
  roots.push(root);
  const home = join(root, "home"),
    workspace = join(root, "project");
  mkdirSync(workspace);
  const state = new NativeManagedState({ tuttiHome: home, relayUrl: origin });
  const row = state.createDraft({
    workspaceRoot: workspace,
    displayName: "Trial",
    surface,

    now,
  });
  const creation = {
    creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
    project_id: row.project_id,
    installation_ref: row.installation_ref,

    surface,
    expires_at: row.expires_at,
    state: "prepared" as const,
  };
  const authorize = () => {
    state.prepared(row.request_ref, creation, now);
    state.validation(row.request_ref, "validated");
  };
  const materialize = () =>
    materializeManagedWorkspace({
      state,
      requestRef: row.request_ref,
      tuttiHome: home,
      environment: {},
      now: () => now,
    });
  const authority = {
    delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
    grant_ref: createPrefixedId(ID_PREFIXES.projectModelGrant),
    relay_project_ref: createRelayProjectRef(),
    installation_ref: row.installation_ref,

    funding_kind: "trial",
    expires_at: null,
    state: "active",
    model_access: "not_enabled",
  } satisfies HostDelegationProjection;
  return { home, workspace, state, row, creation, authorize, materialize, authority };
}

async function registeredFixture(surface: "standalone" | "feishu" = "standalone") {
  const f = fixture(surface);
  f.authorize();
  await f.materialize();
  f.state.registered(f.row.request_ref, f.authority);
  updateMachineProjectRelayBinding({
    tuttiHome: f.home,
    projectId: f.row.project_id,
    relayProjectRef: f.authority.relay_project_ref,
  });
  return f;
}

it.each(["standalone", "feishu"] as const)(
  "switches %s in place, preserves history and prevents stale managed reactivation",
  async (surface) => {
    const f = await registeredFixture(surface);
    const scope = { tuttiHome: f.home, projectId: f.row.project_id, relayUrl: origin };
    const before = readMachineProjectBinding(f.home, f.row.project_id);
    writeFileSync(join(f.workspace, "notes.md"), "Keep my work");
    const sessionInput = {
      ...scope,
      kind: "task_compile" as const,
      ownerRef: "workflow-test",
      compatibility: {
        codexVersion: "test",
        model: "same-model",
        providerFingerprint: "same-provider",
      },
    };
    const oldSession = openCodexDurableSession(sessionInput);
    const result = await switchManagedProjectToByok({
      ...scope,
      ...byokInput,
      validateCredential: validProvider,
    });
    expect(result.kind).toBe("configured");
    expect(readProjectModelAccess(scope)).toMatchObject({
      status: "configured",
      default_model: "model-test",
    });
    expect(readMachineProjectBinding(f.home, f.row.project_id)).toEqual(before);
    expect(readFileSync(join(f.workspace, "notes.md"), "utf8")).toBe("Keep my work");
    expect(f.state.read(f.row.request_ref).state).toBe("registered");
    expect(f.state.projectPointer(f.row.project_id)?.disabled).toBe(true);
    expect(openCodexDurableSession(sessionInput).metadata.session_ref).not.toBe(
      oldSession.metadata.session_ref,
    );
    expect(
      readdirSync(join(f.home, "projects", f.row.project_id)).some((p) =>
        p.startsWith("codex-sessions-retired-"),
      ),
    ).toBe(true);
    const validate = vi.fn(validProvider);
    await expect(
      switchManagedProjectToByok({ ...scope, ...byokInput, validateCredential: validate }),
    ).rejects.toThrow("model_access_changed");
    expect(validate).not.toHaveBeenCalled();
    await expect(f.materialize()).rejects.toThrow("managed_project_binding_conflict");
  },
  20_000,
);

it("keeps managed access and all files unchanged when new credentials fail validation", async () => {
  const f = await registeredFixture();
  const scope = { tuttiHome: f.home, projectId: f.row.project_id, relayUrl: origin };
  const pointer = f.state.projectPointer(f.row.project_id);
  expect(
    await switchManagedProjectToByok({
      ...scope,
      ...byokInput,
      validateCredential: () =>
        Promise.resolve({ kind: "failed", reason: "provider_auth_invalid", retryable: false }),
    }),
  ).toMatchObject({ kind: "validation_failed" });
  expect(f.state.projectPointer(f.row.project_id)).toEqual(pointer);
  expect(readProjectModelAccess(scope).status).toBe("managed");
  expect(readOpenAiProviderConfigProjection(scope).status).toBe("not_configured");
});

it("rejects live Hosts and concurrent startup, even if HTTP is unavailable", async () => {
  const f = await registeredFixture();
  const input = {
    tuttiHome: f.home,
    projectId: f.row.project_id,
    ...byokInput,
    validateCredential: validProvider,
  };
  writeMachineRuntimeEndpoint({
    ...input,
    pid: process.pid,
    workspaceRoot: f.workspace,
    baseUrl: "http://127.0.0.1:4399",
    token: "switch-test-token",
  });
  await expect(switchManagedProjectToByok(input)).rejects.toThrow(
    "managed_project_must_be_stopped",
  );
  deleteMachineRuntimeEndpoint({ ...input, expectedToken: "switch-test-token" });
  const release = acquireManagedWorkspaceLease(f.home, f.workspace);
  try {
    await expect(switchManagedProjectToByok(input)).rejects.toThrow("managed_workspace_busy");
  } finally {
    release();
  }
});

it("Console checks the new endpoint first and refuses to interrupt busy work", async () => {
  const f = await registeredFixture();
  writeMachineRuntimeEndpoint({
    tuttiHome: f.home,
    projectId: f.row.project_id,
    pid: process.pid,
    workspaceRoot: f.workspace,
    baseUrl: "http://127.0.0.1:4399",
    token: "switch-test-token",
  });
  const fetchImpl = vi.fn(() => Promise.resolve(Response.json({ disposition: "busy" })));
  const validate = vi.fn(validProvider);
  const service = new LocalConsoleProjectService({
    tuttiHome: f.home,
    fetchImpl,
    validateProviderCredential: validate,
  });
  const input = {
    base_url: byokInput.apiBaseUrl,
    api_key: byokInput.apiKey,
    model: byokInput.defaultModel,
  };
  await expect(
    service.switchToCustomEndpoint(f.row.project_id, input, { source: "desktop", environment: {} }),
  ).rejects.toMatchObject({ code: "model_access_busy" });
  expect(validate).toHaveBeenCalledTimes(1);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(f.state.projectPointer(f.row.project_id)?.disabled).toBeUndefined();
});

it.each([false, true])(
  "Console keeps the saved BYOK configuration when restart fails=%s",
  async (failRestart) => {
    const f = await registeredFixture();
    const endpoint = {
      tuttiHome: f.home,
      projectId: f.row.project_id,
      pid: 2000000000,
      workspaceRoot: f.workspace,
      baseUrl: "http://127.0.0.1:4399",
      token: "switch-test-token",
    };
    writeMachineRuntimeEndpoint(endpoint);
    let exited = false;
    const originalKill = process.kill.bind(process);
    const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid !== endpoint.pid) return originalKill(pid, signal);
      if (exited) throw Object.assign(new Error("exited"), { code: "ESRCH" });
      return true;
    });
    const spawn = vi.spyOn(managedHost, "spawnDetachedHost").mockImplementation(() => {
      if (failRestart) throw new Error("synthetic start failure");
      return { startup_attempt_ref: "test-attempt" };
    });
    const ready = vi
      .spyOn(managedHost, "waitForManagedHostReady")
      .mockResolvedValue({} as Awaited<ReturnType<typeof managedHost.waitForManagedHostReady>>);
    try {
      const fetchImpl = vi.fn(() => {
        exited = true;
        return Promise.resolve(Response.json({ disposition: "accepted" }));
      });
      const service = new LocalConsoleProjectService({
        tuttiHome: f.home,
        fetchImpl,
        validateProviderCredential: validProvider,
      });
      const result = await service.switchToCustomEndpoint(
        f.row.project_id,
        {
          base_url: byokInput.apiBaseUrl,
          api_key: byokInput.apiKey,
          model: byokInput.defaultModel,
        },
        { source: "desktop", environment: {} },
      );
      expect(result).toEqual({
        status: "configured",
        restart: failRestart ? "failed" : "restarted",
      });
      expect(
        readProjectModelAccess({ tuttiHome: f.home, projectId: f.row.project_id, relayUrl: origin })
          .status,
      ).toBe("configured");
      expect(spawn.mock.calls[0]?.[0].env?.TUTTI_RELAY_URL).toBe(origin);
      if (!failRestart) expect(ready.mock.calls[0]?.[0].inviteMode).toBe("preserve");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      kill.mockRestore();
      spawn.mockRestore();
      ready.mockRestore();
    }
  },
);

it("does not create Git or binding without successful native validation", async () => {
  const f = fixture();
  await expect(f.materialize()).rejects.toThrow("managed_creation_not_validated");
  expect(readdirSync(f.workspace)).toEqual([]);
  expect(readMachineProjectBinding(f.home, f.row.project_id)).toBeNull();
});

it("defers managed Host startup recovery until registration, then runs it only once", async () => {
  const f = fixture();
  f.authorize();
  const preparation = await f.materialize();
  const recovery = vi.spyOn(Phase5ControlPlane.prototype, "runStartupRecovery");
  const host = await startForegroundHostServer({
    preparation,
    endpointHost: "127.0.0.1",
    endpointPort: 0,
    createServer: createHostServer,
  });
  try {
    expect(recovery).not.toHaveBeenCalled();
    f.state.registered(f.row.request_ref, f.authority);
    host.startRecovery();
    host.startRecovery();
    expect(recovery).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
    recovery.mockRestore();
  }
}, 20_000);

it("serializes distinct creation drafts by workspace before Git or binding mutation", async () => {
  const f = fixture();
  f.authorize();
  const unlock = acquireManagedWorkspaceLease(f.home, f.workspace);
  try {
    await expect(f.materialize()).rejects.toThrow("managed_workspace_busy");
    expect(readProjectIdentity(f.workspace)).toMatchObject({ kind: "missing" });
    expect(readMachineProjectBinding(f.home, f.row.project_id)).toBeNull();
  } finally {
    unlock();
  }
  expect((await f.materialize()).project_id).toBe(f.row.project_id);
}, 20_000);

it.each(["standalone", "feishu"] as const)(
  "materializes %s with the reserved identity and preserves edits on retry",
  async (surface) => {
    const f = fixture(surface);
    f.authorize();
    const prepared = await f.materialize();
    expect(prepared.project_id).toBe(f.row.project_id);
    expect(prepared.machine_local.binding.surface_profile.kind).toBe(surface);
    expect(prepared.provider_status).toBe("managed");
    expect(readHostRegistrationSecret(f.home, f.row.project_id).secret).toBe(
      f.row.host_registration_secret,
    );
    expect(readProjectIdentity(f.workspace)).toEqual({
      kind: "present",
      project_id: f.row.project_id,
      source: "git_config",
    });
    const secretBefore = readFileSync(
      getHostRegistrationSecretPath(f.home, f.row.project_id),
      "utf8",
    );
    writeFileSync(join(f.workspace, "notes.md"), "Uncommitted work\n");
    const resumed = await f.materialize();
    expect(resumed.git.mode).toBe("resume_existing");
    expect(resumed.git.baseline_commit_created).toBe(false);
    expect(readFileSync(getHostRegistrationSecretPath(f.home, f.row.project_id), "utf8")).toBe(
      secretBefore,
    );
    const reopened = findNativeManagedProject({
      tuttiHome: f.home,
      relayUrl: origin,
      projectId: f.row.project_id,
    });
    expect(reopened?.journal.request_ref).toBe(f.row.request_ref);
    expect(reopened?.journal.state).toBe("validated");
  },
  20_000,
);

it("rejects a conflicting reserved Host proof before mutating Git", async () => {
  const f = fixture();
  f.authorize();
  ensureMachineProjectBinding({
    tuttiHome: f.home,
    projectId: f.row.project_id,
    workspaceRoot: f.workspace,
    relayUrl: origin,
    surface: "feishu",
  });
  const secret = readHostRegistrationSecret(f.home, f.row.project_id).secret;
  await expect(f.materialize()).rejects.toMatchObject({ code: "project_identity_conflict" });
  expect(readdirSync(f.workspace)).toEqual([]);
  expect(readHostRegistrationSecret(f.home, f.row.project_id).secret).toBe(secret);
});

it("does not overwrite a different Git project identity", async () => {
  const f = fixture();
  f.authorize();
  const git = spawnSync("git", ["init", "-b", "main"], { cwd: f.workspace });
  expect(git.status).toBe(0);
  const other = createProjectId();
  writeProjectIdentity(f.workspace, other);
  await expect(f.materialize()).rejects.toThrow("managed_workspace_identity_changed");
  expect(readProjectIdentity(f.workspace)).toEqual({
    kind: "present",
    project_id: other,
    source: "git_config",
  });
  expect(readMachineProjectBinding(f.home, f.row.project_id)).toBeNull();
});

it("BYOK lookup does not create private managed state", () => {
  const f = fixture();
  const otherHome = join(f.home, "unused-home");
  expect(
    findNativeManagedProject({
      tuttiHome: otherHome,
      relayUrl: origin,
      projectId: createProjectId(),
    }),
  ).toBeNull();
  expect(existsSync(otherHome)).toBe(false);
});

it.each([false, true])(
  "registers a native project and recovers lost_response=%s without a second grant",
  async (lostResponse) => {
    const f = fixture();
    f.authorize();
    const preparation = await f.materialize();
    let activated = false;
    const readback = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          request_ref: f.row.request_ref,
          account_ref: createRelayAccountRef(),
          creation: activated
            ? {
                ...f.creation,
                state: "activated",
                relay_project_ref: f.authority.relay_project_ref,
              }
            : f.creation,
          ...(activated ? { authority: f.authority } : {}),
        }),
      ),
    );
    const registrar = vi.fn<RelayHostConnectionRegistrar>((input) => {
      const first = !activated;
      activated = true;
      if (first && lostResponse) return Promise.reject(new Error("synthetic response lost"));
      return Promise.resolve({
        command_id: input.commandId ?? createIdempotencyKey(),
        disposition: { kind: "registered" },
        result: {
          relay_project: {
            relay_project_ref: f.authority.relay_project_ref,
            display_name: "Trial",
            host_status: "online",
            surface_profile: { kind: "feishu", version: 1 },
          },
          host_connection: {
            host_connection_ref: createHostConnectionRef(),
            relay_project_ref: f.authority.relay_project_ref,
            status: "registered",
            heartbeat_interval_ms: 15000,
            tunnel_url: "wss://relay.example.test/host-control/v1/tunnel",
            connected_at: now.toISOString(),
          },
          host_connection_token: "test-visible-once-token",
          ...(first ? { managed_authority: f.authority } : {}),
        },
      });
    });
    const connect = () =>
      registerHostWithRelay({
        preparation,
        fetchImpl: readback,
        registerRelayHostConnection: registrar,
        serverVersion: "test",
        now: () => now,
      });
    if (lostResponse) await expect(connect()).rejects.toThrow("synthetic response lost");
    await connect();
    expect(f.state.read(f.row.request_ref)).toMatchObject({
      state: "registered",
      authority: f.authority,
    });
    expect(registrar.mock.calls[0]?.[0].managedBootstrap?.creation_ref).toBe(
      f.creation.creation_ref,
    );
    expect(registrar.mock.calls[0]?.[0].hostRegistrationSecret).toBe(
      f.row.host_registration_secret,
    );
    expect(registrar.mock.calls[0]?.[0].accountHandoffToken).toBeUndefined();
    await connect();
    expect(registrar.mock.calls.at(-1)?.[0].managedBootstrap).toBeUndefined();
    expect(readMachineProjectBinding(f.home, f.row.project_id)?.relay_project_ref).toBe(
      f.authority.relay_project_ref,
    );
  },
  20_000,
);
