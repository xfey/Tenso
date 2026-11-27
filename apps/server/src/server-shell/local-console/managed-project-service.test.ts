import { spawn } from "node:child_process";
import { once } from "node:events";
import * as managedHost from "../cli/managed-host.js";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createIdempotencyKey,
  createPrefixedId,
  createRelayAccountRef,
  createRelayProjectRef,
  ID_PREFIXES,
} from "@tutti/shared/ids";
import { LocalConsoleManagedProjectService } from "./managed-project-service.js";
import { LocalConsoleOperationCoordinator } from "./operation-coordinator.js";
import type { LocalConsoleInvocationContext } from "./invocation-context.js";
import { LocalConsoleProjectService } from "./project-service.js";
import { prepareLaunchProject } from "../cli/launch.js";
import {
  getHostRegistrationSecretPath,
  readMachineRuntimeEndpoint,
  updateMachineProjectRelayBinding,
  writeMachineRuntimeEndpoint,
} from "../cli/machine-local.js";
import { readProjectIdentity } from "../cli/project-identity.js";
import { NativeManagedState, findNativeManagedProject } from "../managed-access/state.js";
import { materializeManagedWorkspace } from "../managed-access/workspace.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const now = new Date("2026-09-14T00:00:00.000Z");
function fixture(
  fetchImpl?: typeof fetch,
  projects?: Pick<LocalConsoleProjectService, "launchAuthorizedProject">,
) {
  const root = mkdtempSync(join(tmpdir(), "tutti-console-managed-"));
  roots.push(root);
  const home = join(root, "home"),
    workspace = join(root, "project");
  mkdirSync(workspace);
  const context: LocalConsoleInvocationContext = {
    source: "terminal",
    currentDirectory: workspace,
    environment: { TUTTI_RELAY_URL: "https://relay.example.test" },
  };
  const make = () =>
    new LocalConsoleManagedProjectService({
      tuttiHome: home,
      operations: new LocalConsoleOperationCoordinator(),
      now: () => now,
      serviceEnvironment: {},
      ...(fetchImpl === undefined ? {} : { fetchImpl }),
      ...(projects === undefined ? {} : { projects }),
    });
  const input = {
    request_ref: createIdempotencyKey(),
    workspace_path: workspace,
    display_name: "Trial project",
    surface: "feishu" as const,
  };
  return { home, workspace, context, input, make, service: make() };
}

it("prepares a hash-only handoff; restarting the Console reads the same immutable draft", async () => {
  const f = fixture(),
    first = await f.service.prepare(f.input, f.context);
  expect(first.draft).toMatchObject({
    state: "awaiting_authorization",
    display_name: "Trial project",
    surface: "feishu",
  });
  expect(first.relay_origin).toBe("https://relay.example.test");
  expect(first.preparation).toHaveProperty("trial_consent", "trial-project-v1");
  expect(JSON.stringify(first.preparation)).not.toContain(f.workspace);
  expect(first.preparation).not.toHaveProperty("installation_secret");
  expect(first.preparation).not.toHaveProperty("host_registration_secret");
  expect(await f.make().prepare(f.input, f.context)).toEqual(first);
  await expect(
    f.service.prepare({ ...f.input, display_name: "Different" }, f.context),
  ).rejects.toThrow("managed_creation_mismatch");
  expect(readdirSync(f.workspace)).toEqual([]);
});

it("checks Relay, validates once through its fixed route, and does not launch or mutate Git", async () => {
  const creationRef = createPrefixedId(ID_PREFIXES.managedCreation);
  const fetchImpl = vi.fn<typeof fetch>();
  const f = fixture(fetchImpl),
    prepared = await f.service.prepare(f.input, f.context);
  const creation = {
    creation_ref: creationRef,
    project_id: prepared.draft.project_id,
    installation_ref: prepared.preparation.installation_ref,
    surface: "feishu",

    expires_at: prepared.draft.expires_at,
    state: "prepared",
  };
  const receipt = {
    request_ref: f.input.request_ref,
    account_ref: createRelayAccountRef(),
    creation,
  };
  // Validation projection deliberately excludes preparation-only fields.
  fetchImpl.mockImplementation((url) =>
    Promise.resolve(
      (url as URL).pathname.endsWith("/preparation")
        ? Response.json(receipt)
        : Response.json({
            creation_ref: creationRef,
            project_id: creation.project_id,
            installation_ref: creation.installation_ref,

            route_ref: "light-v1",
            state: "succeeded",
            reason_code: "validation_succeeded",
            http_status: 200,
          }),
    ),
  );
  const result = await f.service.validate(f.input.request_ref, f.context);
  expect(result.draft.state).toBe("validated");
  expect(result.validation.state).toBe("succeeded");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(readdirSync(f.workspace)).toEqual([]);
  expect(readdirSync(f.home)).toEqual(["credentials"]);
});

it("confirms with the private Console login, then separately proves the native draft without Git or launch", async () => {
  const fetchImpl = vi.fn<typeof fetch>(),
    f = fixture(fetchImpl);
  const prepared = await f.service.prepare(f.input, f.context);
  const creation = {
    creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
    project_id: prepared.draft.project_id,
    installation_ref: prepared.preparation.installation_ref,
    surface: "feishu",
    expires_at: prepared.draft.expires_at,
    state: "prepared",
  };
  const token = "c".repeat(43);
  await expect(f.service.authorize(f.input.request_ref, f.context)).rejects.toThrow(
    "console_setup_access_invalid",
  );
  expect(fetchImpl).not.toHaveBeenCalled();
  fetchImpl.mockImplementation((url, init) => {
    expect((url as URL).origin).toBe("https://relay.example.test");
    expect(init?.redirect).toBe("error");
    const body: unknown = JSON.parse(init?.body as string);
    if ((url as URL).pathname.endsWith("/prepare")) {
      expect(body).toEqual({ console_token: token, preparation: prepared.preparation });
      return Promise.resolve(Response.json(creation));
    }
    expect((url as URL).pathname).toBe("/host-control/v1/managed-authority/preparation");
    expect(body).not.toHaveProperty("console_token");
    expect(body).toHaveProperty("installation_secret");
    return Promise.resolve(
      Response.json({
        request_ref: f.input.request_ref,
        account_ref: createRelayAccountRef(),
        creation,
      }),
    );
  });
  const result = await f.service.authorize(f.input.request_ref, f.context, token);
  expect(result.draft.state).toBe("prepared");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(result)).not.toContain(token);
  expect(readdirSync(f.workspace)).toEqual([]);
});

it("does not hide rejected Console access behind an earlier native preparation", async () => {
  const fetchImpl = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      Response.json(
        {
          error: { code: "console_setup_access_invalid", request_id: "treq_setup" },
        },
        { status: 401 },
      ),
    ),
  );
  const f = fixture(fetchImpl);
  await f.service.prepare(f.input, f.context);
  await expect(
    f.service.authorize(f.input.request_ref, f.context, "c".repeat(43)),
  ).rejects.toHaveProperty("code", "console_setup_access_invalid");
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(f.service.read(f.input.request_ref, f.context).draft.state).toBe("awaiting_authorization");
  expect(readdirSync(f.workspace)).toEqual([]);
});

it("does not grant validation from a browser receipt or invalid local input", async () => {
  const f = fixture();
  await expect(
    f.service.prepare({ ...f.input, account_ref: "forged" } as never, f.context),
  ).rejects.toThrow("managed_creation_input_invalid");
  await expect(f.service.prepare({ ...f.input, display_name: " " }, f.context)).rejects.toThrow(
    "managed_creation_input_invalid",
  );
  expect(readdirSync(f.workspace)).toEqual([]);
});

it("launches only after native validation and rechecks revocation before invoking the process owner", async () => {
  const fetchImpl = vi.fn<typeof fetch>(),
    launchAuthorizedProject = vi.fn<LocalConsoleProjectService["launchAuthorizedProject"]>();
  const f = fixture(fetchImpl, { launchAuthorizedProject }),
    prepared = await f.service.prepare(f.input, f.context);
  const creationRef = createPrefixedId(ID_PREFIXES.managedCreation);
  const receipt = {
    request_ref: f.input.request_ref,
    account_ref: createRelayAccountRef(),
    creation: {
      creation_ref: creationRef,
      project_id: prepared.draft.project_id,
      installation_ref: prepared.preparation.installation_ref,
      surface: "feishu",

      expires_at: prepared.draft.expires_at,
      state: "prepared",
    },
  };
  fetchImpl.mockImplementation((url) =>
    Promise.resolve(
      (url as URL).pathname.endsWith("/preparation")
        ? Response.json(receipt)
        : Response.json({
            ...receipt.creation,
            surface: undefined,
            expires_at: undefined,
            route_ref: "light-v1",
            state: "succeeded",
            reason_code: "validation_succeeded",
            http_status: 200,
          }),
    ),
  );
  await expect(f.service.launch(f.input.request_ref, f.context)).rejects.toThrow(
    "managed_creation_not_validated",
  );
  expect(launchAuthorizedProject).not.toHaveBeenCalled();
  await f.service.validate(f.input.request_ref, f.context);
  await f.service.launch(f.input.request_ref, f.context);
  expect(launchAuthorizedProject).toHaveBeenCalledTimes(1);
  expect(launchAuthorizedProject.mock.calls[0]?.[1]).toBe(f.input.request_ref);
  fetchImpl.mockResolvedValue(
    Response.json({ error: { code: "host_delegation_revoked" } }, { status: 403 }),
  );
  await expect(f.service.launch(f.input.request_ref, f.context)).rejects.toThrow();
  expect(launchAuthorizedProject).toHaveBeenCalledTimes(1);
  expect(readdirSync(f.workspace)).toEqual([]);
});

it.each(["standalone", "feishu"] as const)(
  "explicitly enrolls a stopped %s project without replacing identity or working files",
  async (surface) => {
    const f = fixture();
    const original = await prepareLaunchProject({
      workspacePath: f.workspace,
      yes: true,
      projectSurface: surface,
      env: { TUTTI_HOME: f.home, ...f.context.environment },
    });
    const relayRef = createRelayProjectRef();
    updateMachineProjectRelayBinding({
      tuttiHome: f.home,
      projectId: original.project_id,
      relayProjectRef: relayRef,
    });
    const secretPath = getHostRegistrationSecretPath(f.home, original.project_id),
      secretBefore = readFileSync(secretPath, "utf8");
    writeFileSync(join(f.workspace, "user-notes.txt"), "Uncommitted user work\n");
    const input = { ...f.input, surface, existing_project_id: original.project_id };
    await expect(f.service.prepare({ ...f.input, surface }, f.context)).rejects.toThrow(
      "managed_existing_project_requires_opt_in",
    );
    const prepared = await f.service.prepare(input, f.context);
    expect(prepared.preparation.existing_relay_project_ref).toBe(relayRef);
    expect(prepared.draft.project_id).toBe(original.project_id);
    expect(
      findNativeManagedProject({
        tuttiHome: f.home,
        relayUrl: prepared.relay_origin,
        projectId: original.project_id,
      }),
    ).toBeNull();
    const state = new NativeManagedState({ tuttiHome: f.home, relayUrl: prepared.relay_origin });
    state.prepared(
      input.request_ref,
      {
        ...prepared.preparation,
        creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
        expires_at: prepared.draft.expires_at,
      },
      now,
    );
    state.validation(input.request_ref, "validated");
    const result = await materializeManagedWorkspace({
      state,
      requestRef: input.request_ref,
      tuttiHome: f.home,
      environment: {},
      now: () => now,
    });
    expect(result.provider_status).toBe("managed");
    expect(result.git.baseline_commit_created).toBe(false);
    expect(readFileSync(secretPath, "utf8")).toBe(secretBefore);
    expect(readFileSync(join(f.workspace, "user-notes.txt"), "utf8")).toBe(
      "Uncommitted user work\n",
    );
    expect(readProjectIdentity(f.workspace)).toMatchObject({ project_id: original.project_id });
  },
  20_000,
);

it("allows private preparation for a running project but fails closed at cutover, and rejects Surface mismatch", async () => {
  const f = fixture();
  const project = await prepareLaunchProject({
    workspacePath: f.workspace,
    yes: true,
    env: { TUTTI_HOME: f.home, ...f.context.environment },
  });
  updateMachineProjectRelayBinding({
    tuttiHome: f.home,
    projectId: project.project_id,
    relayProjectRef: createRelayProjectRef(),
  });
  const input = { ...f.input, existing_project_id: project.project_id };
  await expect(f.service.prepare(input, f.context)).rejects.toThrow(
    "managed_existing_project_mismatch",
  );
  writeMachineRuntimeEndpoint({
    tuttiHome: f.home,
    projectId: project.project_id,
    pid: process.pid,
    baseUrl: "http://127.0.0.1:1",
    workspaceRoot: f.workspace,
  });
  const prepared = await f.service.prepare({ ...input, surface: "standalone" }, f.context);
  const state = new NativeManagedState({ tuttiHome: f.home, relayUrl: prepared.relay_origin });
  const fetchImpl = vi.fn<typeof fetch>(() =>
    Promise.resolve(Response.json({ disposition: "busy" })),
  );
  const projects = new LocalConsoleProjectService({ tuttiHome: f.home, fetchImpl, now: () => now });
  await expect(
    projects.launchAuthorizedProject(state, input.request_ref, f.context),
  ).rejects.toThrow("managed_creation_not_validated");
  expect(fetchImpl).not.toHaveBeenCalled();
  state.prepared(
    input.request_ref,
    {
      ...prepared.preparation,
      creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
      expires_at: prepared.draft.expires_at,
    },
    now,
  );
  state.validation(input.request_ref, "validated");
  await expect(
    projects.launchAuthorizedProject(state, input.request_ref, f.context),
  ).rejects.toHaveProperty("code", "model_access_busy");
  expect(
    fetchImpl.mock.calls.map(([url]) => new URL(url instanceof Request ? url.url : url).pathname),
  ).toEqual(["/host-local/v1/shutdown-if-idle"]);
  expect(state.projectPointer(project.project_id)).toBeNull();
  await expect(
    materializeManagedWorkspace({
      state,
      requestRef: input.request_ref,
      tuttiHome: f.home,
      environment: {},
      now: () => now,
    }),
  ).rejects.toThrow("managed_project_must_be_stopped");
  expect(readProjectIdentity(f.workspace)).toMatchObject({ project_id: project.project_id });
}, 20_000);

it("restores an idle running project only after validation, preserving identity and working files", async () => {
  const f = fixture();
  const original = await prepareLaunchProject({
    workspacePath: f.workspace,
    yes: true,
    projectSurface: "feishu",
    env: { TUTTI_HOME: f.home, ...f.context.environment },
  });
  const relayRef = createRelayProjectRef();
  updateMachineProjectRelayBinding({
    tuttiHome: f.home,
    projectId: original.project_id,
    relayProjectRef: relayRef,
  });
  writeFileSync(join(f.workspace, "user-notes.txt"), "keep uncommitted work");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const exit = once(child, "exit");
  try {
    writeMachineRuntimeEndpoint({
      tuttiHome: f.home,
      projectId: original.project_id,
      pid: child.pid!,
      baseUrl: "http://127.0.0.1:1",
      workspaceRoot: f.workspace,
    });
    const prepared = await f.service.prepare(
      { ...f.input, existing_project_id: original.project_id },
      f.context,
    );
    const state = new NativeManagedState({ tuttiHome: f.home, relayUrl: prepared.relay_origin });
    state.prepared(
      f.input.request_ref,
      {
        ...prepared.preparation,
        creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
        expires_at: prepared.draft.expires_at,
      },
      now,
    );
    state.validation(f.input.request_ref, "validated");
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      expect(new URL(url instanceof Request ? url.url : url).pathname).toBe(
        "/host-local/v1/shutdown-if-idle",
      );
      expect(state.projectPointer(original.project_id)).toBeNull();
      child.kill();
      await exit;
      return Response.json({ disposition: "accepted" });
    });
    const projects = new LocalConsoleProjectService({
      tuttiHome: f.home,
      fetchImpl,
      now: () => now,
    });
    const spawnHost = vi.spyOn(managedHost, "spawnDetachedHost").mockImplementation(() => {
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
      expect(state.projectPointer(original.project_id)?.request_ref).toBe(f.input.request_ref);
      return { startup_attempt_ref: "fixture-start" };
    });
    vi.spyOn(managedHost, "waitForManagedHostReady").mockResolvedValue({
      endpoint: readMachineRuntimeEndpoint(f.home, original.project_id)!,
    });
    vi.spyOn(projects, "listProjects").mockResolvedValue([
      {
        project_id: original.project_id,
        display_name: "Notes",
        workspace_path: f.workspace,
        surface_profile: { kind: "feishu", version: 1 },
        status: "online",
        provider_status: "managed",
      },
    ]);
    const result = await projects.launchAuthorizedProject(state, f.input.request_ref, f.context);
    expect(result.project.project_id).toBe(original.project_id);
    expect(spawnHost).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(f.workspace, "user-notes.txt"), "utf8")).toBe("keep uncommitted work");
    expect(readProjectIdentity(f.workspace)).toMatchObject({ project_id: original.project_id });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exit;
    }
  }
}, 20_000);
