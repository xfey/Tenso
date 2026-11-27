import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createHostConnectionRef,
  createProjectId,
  createRelayProjectRef,
  relayProjectRouteSegment,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  writeOpenAiApiKeyCredential,
  writeProjectOpenAiProviderConfig,
} from "../../providers/openai/index.js";
import {
  ensureMachineProjectBinding,
  updateMachineProjectRelayBinding,
  writeMachineRuntimeEndpoint,
} from "../cli/machine-local.js";
import { writeProjectIdentity } from "../cli/project-identity.js";
import { readCliVersion } from "../cli/version.js";
import {
  LocalConsoleProjectService,
  localConsoleProviderValidationMessage,
} from "./project-service.js";

function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-local-console-projects-"));
  return Promise.resolve(fn(tempDir)).finally(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });
}

function prepareRunningOpenProject(
  tempDir: string,
  options: { surface?: "standalone" | "feishu" } = {},
) {
  const tuttiHome = join(tempDir, "home");
  const workspaceRoot = join(tempDir, "workspace");
  const projectId = createProjectId();
  const relayProjectRef = createRelayProjectRef();
  const hostConnectionRef = createHostConnectionRef();
  mkdirSync(workspaceRoot, { recursive: true });
  const git = spawnSync("git", ["init", "-b", "tutti/mainline"], {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });
  if (git.status !== 0) {
    throw new Error(git.stderr || "git init failed");
  }
  writeProjectIdentity(workspaceRoot, projectId);
  ensureMachineProjectBinding({
    tuttiHome,
    projectId,
    workspaceRoot,
    displayNameSnapshot: "Recoverable project",
    relayUrl: "https://relay.example",
    ...(options.surface === undefined ? {} : { surface: options.surface }),
  });
  updateMachineProjectRelayBinding({ tuttiHome, projectId, relayProjectRef });
  const credentialRef = "cred_local_console_open_handoff";
  writeOpenAiApiKeyCredential({
    tuttiHome,
    projectId,
    credentialRef,
    apiKey: "sk-proj-1234567890SECRET",
  });
  writeProjectOpenAiProviderConfig(tuttiHome, projectId, {
    provider: "openai",
    auth_kind: "api_key",
    credential_ref: credentialRef,
    redacted_key: "sk-proj...CRET",
    default_model: "gpt-5.5",
    validated_at: "2026-08-14T00:00:00.000Z",
  });
  writeMachineRuntimeEndpoint({
    tuttiHome,
    projectId,
    pid: process.pid,
    baseUrl: "http://127.0.0.1:4399",
    token: "runtime-token",
    workspaceRoot,
  });

  return { tuttiHome, workspaceRoot, projectId, relayProjectRef, hostConnectionRef };
}

function localConsoleHostResponse(input: {
  projectId: string;
  relayProjectRef: string;
  hostConnectionRef: string;
  joinUrl?: string;
  expiresAt?: string;
  feishuSetup?:
    | { state: "connected" }
    | { state: "account_handoff_required" }
    | {
        state: "pairing_required";
        pairing_code: string;
        command: string;
        expires_at: string;
        visibility: "visible_once";
      }
    | { state: "pairing_required"; visibility: "not_recoverable" };
}) {
  return {
    project_id: input.projectId,
    relay_connection: {
      status: "connected" as const,
      last_connected_at: "2026-08-14T00:00:00.000Z",
    },
    relay: {
      relay_project_ref: input.relayProjectRef,
      host_connection_ref: input.hostConnectionRef,
      ...(input.joinUrl === undefined ? {} : { join_url: input.joinUrl }),
      join_url_visibility:
        input.joinUrl === undefined ? ("not_recoverable" as const) : ("visible_once" as const),
      ...(input.expiresAt === undefined ? {} : { join_token_expires_at: input.expiresAt }),
      join_token_reusable: true,
      tunnel_url: "wss://relay.example/host-control/v1/tunnel",
      connected_at: "2026-08-14T00:00:00.000Z",
      ...(input.feishuSetup === undefined ? {} : { feishu_setup: input.feishuSetup }),
    },
  };
}

describe("Local Console project projections", () => {
  it("explains bounded Provider validation failures without exposing upstream response text", () => {
    expect(
      localConsoleProviderValidationMessage({
        kind: "validation_failed",
        reason: "provider_network_error",
        retryable: false,
        diagnostic: {
          error_name: "NotFoundError",
          http_status: 404,
          retryable_evidence: [],
        },
      }),
    ).toBe("This Base URL does not expose an OpenAI-compatible POST /responses endpoint.");
    expect(
      localConsoleProviderValidationMessage({
        kind: "validation_failed",
        reason: "provider_model_unavailable",
        retryable: false,
      }),
    ).toBe("The selected model is not available through this Responses API endpoint.");
  });

  it("validates the Provider before creating Git adoption state", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      mkdirSync(workspaceRoot, { recursive: true });
      writeFileSync(join(workspaceRoot, ".env.example"), "API_URL=http://localhost\n", "utf8");

      const service = new LocalConsoleProjectService({
        tuttiHome,
        validateProviderCredential: () =>
          Promise.resolve({
            kind: "failed",
            reason: "provider_model_unavailable",
            retryable: false,
          }),
      });

      await expect(
        service.launchProject(
          {
            workspacePath: workspaceRoot,
            project: { display_name: "Existing project" },
            provider: {
              base_url: "https://provider.example/v1",
              api_key: "example-provider-token",
              model: "missing-model",
            },
          },
          { source: "terminal", currentDirectory: tempDir, environment: {} },
        ),
      ).rejects.toMatchObject({
        code: "provider_model_unavailable",
      });

      expect(existsSync(join(workspaceRoot, ".git"))).toBe(false);
      expect(existsSync(tuttiHome)).toBe(false);
    });
  });

  it("requires a Provider before creating bootstrap state", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      mkdirSync(workspaceRoot, { recursive: true });
      writeFileSync(join(workspaceRoot, "README.md"), "# New project\n", "utf8");

      const service = new LocalConsoleProjectService({ tuttiHome });
      await expect(
        service.launchProject(
          {
            workspacePath: workspaceRoot,
            project: { display_name: "New project" },
          },
          { source: "terminal", currentDirectory: tempDir, environment: {} },
        ),
      ).rejects.toMatchObject({
        code: "provider_configuration_required",
      });

      expect(existsSync(join(workspaceRoot, ".git"))).toBe(false);
      expect(existsSync(tuttiHome)).toBe(false);
    });
  });

  it("exposes a stable Relay open handoff and the first machine binding date", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const relayProjectRef = createRelayProjectRef();
      mkdirSync(workspaceRoot, { recursive: true });
      const git = spawnSync("git", ["init", "-b", "tutti/mainline"], {
        cwd: workspaceRoot,
        encoding: "utf8",
        shell: false,
      });
      if (git.status !== 0) {
        throw new Error(git.stderr || "git init failed");
      }
      writeProjectIdentity(workspaceRoot, projectId);
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Stable Open",
        relayUrl: "https://relay.example",
        now: () => new Date("2026-07-27T00:00:00.000Z"),
      });
      updateMachineProjectRelayBinding({
        tuttiHome,
        projectId,
        relayProjectRef,
        now: () => new Date("2026-07-28T00:00:00.000Z"),
      });
      const credentialRef = "cred_local_console_test";
      writeOpenAiApiKeyCredential({
        tuttiHome,
        projectId,
        credentialRef,
        apiKey: "sk-proj-1234567890SECRET",
      });
      writeProjectOpenAiProviderConfig(tuttiHome, projectId, {
        provider: "openai",
        auth_kind: "api_key",
        credential_ref: credentialRef,
        redacted_key: "sk-proj...CRET",
        default_model: "gpt-5.5",
        validated_at: "2026-07-27T00:00:00.000Z",
      });

      const service = new LocalConsoleProjectService({ tuttiHome });
      const projects = await service.listProjects({
        source: "terminal",
        currentDirectory: tempDir,
        environment: { TUTTI_RELAY_URL: "https://different.example" },
      });

      expect(projects).toEqual([
        expect.objectContaining({
          project_id: projectId,
          status: "stopped",
          provider_status: "configured",
          provider_model: "gpt-5.5",
          created_at: "2026-07-27T00:00:00.000Z",
          open_url: `https://relay.example/projects?open=${relayProjectRouteSegment(relayProjectRef)}`,
        }),
      ]);
    });
  });

  it("projects Feishu runtime management without Standalone open or invite entry", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "feishu-workspace");
      const projectId = createProjectId();
      const relayProjectRef = createRelayProjectRef();
      mkdirSync(workspaceRoot, { recursive: true });
      const git = spawnSync("git", ["init", "-b", "tutti/mainline"], {
        cwd: workspaceRoot,
        encoding: "utf8",
        shell: false,
      });
      if (git.status !== 0) {
        throw new Error(git.stderr || "git init failed");
      }
      writeProjectIdentity(workspaceRoot, projectId);
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Feishu project",
        relayUrl: "https://relay.example",
        surface: "feishu",
      });
      updateMachineProjectRelayBinding({ tuttiHome, projectId, relayProjectRef });

      const service = new LocalConsoleProjectService({ tuttiHome });
      const context = {
        source: "terminal" as const,
        currentDirectory: tempDir,
        environment: {},
      };
      const projects = await service.listProjects(context);

      expect(projects).toEqual([
        expect.objectContaining({
          project_id: projectId,
          surface_profile: { kind: "feishu", version: 1 },
        }),
      ]);
      expect(projects[0]).not.toHaveProperty("open_url");
      await expect(service.openProject(projectId, context)).rejects.toMatchObject({
        code: "project_surface_mismatch",
      });
      await expect(service.refreshInvite(projectId, context)).rejects.toMatchObject({
        code: "project_surface_mismatch",
      });
      await expect(service.readFeishuSetup(projectId, context)).rejects.toMatchObject({
        code: "host_not_running",
      });
    });
  });

  it("reads an active Feishu setup capability without adding it to the project list", async () => {
    await withTempDir(async (tempDir) => {
      const project = prepareRunningOpenProject(tempDir, { surface: "feishu" });
      const command = "/tenso connect YWM6KPVEP44LH5SXDE7P";
      const launchStatus = localConsoleHostResponse({
        projectId: project.projectId,
        relayProjectRef: project.relayProjectRef,
        hostConnectionRef: project.hostConnectionRef,
        feishuSetup: {
          state: "pairing_required",
          pairing_code: "YWM6KPVEP44LH5SXDE7P",
          command,
          expires_at: "2026-08-14T00:10:00.000Z",
          visibility: "visible_once",
        },
      });
      const service = new LocalConsoleProjectService({
        tuttiHome: project.tuttiHome,
        now: () => new Date("2026-08-14T00:05:00.000Z"),
        fetchImpl: (input) => {
          const path = new URL(input.toString()).pathname;
          if (path === "/health") {
            return Promise.resolve(
              Response.json({
                service: "tutti-host",
                status: "ok",
                version: readCliVersion(),
                readiness: { api: "ready", store: "ready", relay: "connected" },
              }),
            );
          }
          if (path === "/host-local/v1/launch-status") {
            return Promise.resolve(Response.json(launchStatus));
          }
          throw new Error(`Unexpected request: ${path}`);
        },
      });
      const context = {
        source: "terminal" as const,
        currentDirectory: tempDir,
        environment: {},
      };

      await expect(service.readFeishuSetup(project.projectId, context)).resolves.toMatchObject({
        state: "pairing_required",
        visibility: "visible_once",
        command,
      });
      expect(JSON.stringify(await service.listProjects(context))).not.toContain(command);
    });
  });

  it("does not return an expired visible-once Feishu setup command", async () => {
    await withTempDir(async (tempDir) => {
      const project = prepareRunningOpenProject(tempDir, { surface: "feishu" });
      const command = "/tenso connect YWM6KPVEP44LH5SXDE7P";
      const launchStatus = localConsoleHostResponse({
        projectId: project.projectId,
        relayProjectRef: project.relayProjectRef,
        hostConnectionRef: project.hostConnectionRef,
        feishuSetup: {
          state: "pairing_required",
          pairing_code: "YWM6KPVEP44LH5SXDE7P",
          command,
          expires_at: "2026-08-14T00:04:59.000Z",
          visibility: "visible_once",
        },
      });
      const service = new LocalConsoleProjectService({
        tuttiHome: project.tuttiHome,
        now: () => new Date("2026-08-14T00:05:00.000Z"),
        fetchImpl: (input) => {
          const path = new URL(input.toString()).pathname;
          if (path === "/health") {
            return Promise.resolve(
              Response.json({
                service: "tutti-host",
                status: "ok",
                version: readCliVersion(),
                readiness: { api: "ready", store: "ready", relay: "connected" },
              }),
            );
          }
          if (path === "/host-local/v1/launch-status") {
            return Promise.resolve(Response.json(launchStatus));
          }
          throw new Error(`Unexpected request: ${path}`);
        },
      });

      const setup = await service.readFeishuSetup(project.projectId, {
        source: "terminal",
        currentDirectory: tempDir,
        environment: {},
      });
      expect(setup).toEqual({ state: "pairing_required", visibility: "not_recoverable" });
      expect(JSON.stringify(setup)).not.toContain(command);
    });
  });

  it("rejects a Feishu setup read for a Standalone project", async () => {
    await withTempDir(async (tempDir) => {
      const project = prepareRunningOpenProject(tempDir);
      const service = new LocalConsoleProjectService({
        tuttiHome: project.tuttiHome,
        fetchImpl: (input) => {
          const path = new URL(input.toString()).pathname;
          if (path === "/health") {
            return Promise.resolve(
              Response.json({
                service: "tutti-host",
                status: "ok",
                version: readCliVersion(),
                readiness: { api: "ready", store: "ready", relay: "connected" },
              }),
            );
          }
          throw new Error(`Unexpected request: ${path}`);
        },
      });

      await expect(
        service.readFeishuSetup(project.projectId, {
          source: "terminal",
          currentDirectory: tempDir,
          environment: {},
        }),
      ).rejects.toMatchObject({ code: "project_surface_mismatch" });
    });
  });

  it.each([
    {
      name: "enters Join when the Relay project has no memberships",
      membershipResponse: { status: 200, body: { membership_state: "empty" } },
      expectedKind: "project_join",
    },
    {
      name: "uses stable Open when Relay memberships are established",
      membershipResponse: { status: 200, body: { membership_state: "established" } },
      expectedKind: "project_open",
    },
    {
      name: "uses stable Open when the membership lookup is unavailable",
      membershipResponse: { status: 503, body: { error: { code: "internal_error" } } },
      expectedKind: "project_open",
    },
  ])("$name", async ({ membershipResponse, expectedKind }) => {
    await withTempDir(async (tempDir) => {
      const project = prepareRunningOpenProject(tempDir);
      const otherId = createProjectId();
      const otherRoot = join(tempDir, "other-project");
      mkdirSync(otherRoot);
      expect(spawnSync("git", ["init", "-b", "tutti/mainline"], { cwd: otherRoot }).status).toBe(0);
      writeProjectIdentity(otherRoot, otherId);
      ensureMachineProjectBinding({
        tuttiHome: project.tuttiHome,
        projectId: otherId,
        workspaceRoot: otherRoot,
      });
      writeMachineRuntimeEndpoint({
        tuttiHome: project.tuttiHome,
        projectId: otherId,
        workspaceRoot: otherRoot,
        pid: process.pid,
        baseUrl: "http://127.0.0.1:4398",
        token: "other-runtime-token",
      });
      let unrelatedRequests = 0;
      const joinUrl = "https://relay.example/join/still-fresh";
      const launchStatus = localConsoleHostResponse({
        ...project,
        joinUrl,
        expiresAt: "2026-08-15T00:00:00.000Z",
      });
      let membershipRequestCount = 0;
      let rotateRequestCount = 0;
      const service = new LocalConsoleProjectService({
        tuttiHome: project.tuttiHome,
        now: () => new Date("2026-08-14T00:00:00.000Z"),
        fetchImpl: (input) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.port === "4398") {
            unrelatedRequests += 1;
            return Promise.reject(new Error("Unrelated Host is unreachable"));
          }
          if (url.pathname === "/health") {
            return Promise.resolve(
              Response.json({
                service: "tutti-host",
                status: "ok",
                version: readCliVersion(),
                readiness: { api: "ready", store: "ready", relay: "connected" },
              }),
            );
          }
          if (url.pathname === "/host-local/v1/provider/config") {
            return Promise.resolve(
              Response.json({
                status: "configured",
                provider: "openai",
                auth_kind: "api_key",
                redacted_key: "sk-proj...CRET",
                default_model: "gpt-5.5",
                validated_at: "2026-08-14T00:00:00.000Z",
              }),
            );
          }
          if (url.pathname === "/host-local/v1/launch-status") {
            return Promise.resolve(Response.json(launchStatus));
          }
          if (url.pathname === "/host-control/v1/projects/membership-state") {
            membershipRequestCount += 1;
            return Promise.resolve(
              Response.json(membershipResponse.body, { status: membershipResponse.status }),
            );
          }
          if (url.pathname === "/host-local/v1/invite/rotate") {
            rotateRequestCount += 1;
          }
          return Promise.resolve(new Response("not found", { status: 404 }));
        },
      });

      const result = await service.openProject(project.projectId, {
        source: "terminal",
        currentDirectory: tempDir,
        environment: {},
      });

      expect(result).toMatchObject({
        host_update: "not_needed",
        handoff: {
          kind: expectedKind,
          url:
            expectedKind === "project_join"
              ? joinUrl
              : `https://relay.example/projects?open=${relayProjectRouteSegment(project.relayProjectRef)}`,
        },
      });
      expect(result.project).not.toHaveProperty("join_url");
      expect(membershipRequestCount).toBe(1);
      expect(rotateRequestCount).toBe(0);
      expect(unrelatedRequests).toBe(0);
    });
  });

  it("rotates the invitation only when an empty project has no fresh visible URL", async () => {
    await withTempDir(async (tempDir) => {
      const project = prepareRunningOpenProject(tempDir);
      const expired = localConsoleHostResponse({
        ...project,
        joinUrl: "https://relay.example/join/expired",
        expiresAt: "2026-08-14T00:04:00.000Z",
      });
      const refreshedJoinUrl = "https://relay.example/join/refreshed";
      const refreshed = localConsoleHostResponse({
        ...project,
        joinUrl: refreshedJoinUrl,
        expiresAt: "2026-08-15T00:00:00.000Z",
      });
      let rotateRequestCount = 0;
      const service = new LocalConsoleProjectService({
        tuttiHome: project.tuttiHome,
        now: () => new Date("2026-08-14T00:00:00.000Z"),
        fetchImpl: (input) => {
          const url = input instanceof URL ? input : new URL(input);
          switch (url.pathname) {
            case "/health":
              return Promise.resolve(
                Response.json({
                  service: "tutti-host",
                  status: "ok",
                  version: readCliVersion(),
                  readiness: { api: "ready", store: "ready", relay: "connected" },
                }),
              );
            case "/host-local/v1/provider/config":
              return Promise.resolve(
                Response.json({
                  status: "configured",
                  provider: "openai",
                  auth_kind: "api_key",
                  redacted_key: "sk-proj...CRET",
                  default_model: "gpt-5.5",
                  validated_at: "2026-08-14T00:00:00.000Z",
                }),
              );
            case "/host-local/v1/launch-status":
              return Promise.resolve(Response.json(expired));
            case "/host-control/v1/projects/membership-state":
              return Promise.resolve(Response.json({ membership_state: "empty" }));
            case "/host-local/v1/invite/rotate":
              rotateRequestCount += 1;
              return Promise.resolve(Response.json(refreshed));
            default:
              return Promise.resolve(new Response("not found", { status: 404 }));
          }
        },
      });

      await expect(
        service.openProject(project.projectId, {
          source: "terminal",
          currentDirectory: tempDir,
          environment: {},
        }),
      ).resolves.toMatchObject({
        host_update: "not_needed",
        handoff: { kind: "project_join", url: refreshedJoinUrl },
      });
      expect(rotateRequestCount).toBe(1);
    });
  });

  it("opens an older Host without forcing an unsupported update takeover", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const relayProjectRef = createRelayProjectRef();
      mkdirSync(workspaceRoot, { recursive: true });
      const git = spawnSync("git", ["init", "-b", "tutti/mainline"], {
        cwd: workspaceRoot,
        encoding: "utf8",
        shell: false,
      });
      if (git.status !== 0) {
        throw new Error(git.stderr || "git init failed");
      }
      writeProjectIdentity(workspaceRoot, projectId);
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Older Host",
        relayUrl: "https://relay.example",
      });
      updateMachineProjectRelayBinding({ tuttiHome, projectId, relayProjectRef });
      const credentialRef = "cred_local_console_old_host";
      writeOpenAiApiKeyCredential({
        tuttiHome,
        projectId,
        credentialRef,
        apiKey: "sk-proj-1234567890SECRET",
      });
      writeProjectOpenAiProviderConfig(tuttiHome, projectId, {
        provider: "openai",
        auth_kind: "api_key",
        credential_ref: credentialRef,
        redacted_key: "sk-proj...CRET",
        default_model: "gpt-5.5",
        validated_at: "2026-07-27T00:00:00.000Z",
      });

      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: process.pid,
        baseUrl: "http://127.0.0.1:4399",
        token: "old-runtime-token",
        workspaceRoot,
      });
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      const fetchImpl = (input: string | URL): Promise<Response> => {
        const path = new URL(input.toString()).pathname;
        if (path === "/health") {
          return Promise.resolve(
            json({
              service: "tutti-host",
              status: "ok",
              version: "0.1.34",
              readiness: { api: "ready", store: "ready", relay: "connected" },
            }),
          );
        }
        if (path === "/host-local/v1/launch-status") {
          return Promise.resolve(
            json({
              project_id: projectId,
              relay_connection: { status: "connected" },
              relay: {
                relay_project_ref: relayProjectRef,
                host_connection_ref: "host_connection_01ARZ3NDEKTSV4RRFFQ69G5FAV",
                join_url_visibility: "not_recoverable",
                tunnel_url: "wss://relay.example/host-control/v1/tunnel",
                connected_at: "2026-07-27T00:00:00.000Z",
              },
            }),
          );
        }
        if (path === "/host-local/v1/provider/config") {
          return Promise.resolve(
            json({
              status: "configured",
              provider: "openai",
              auth_kind: "api_key",
              redacted_key: "sk-proj...CRET",
              default_model: "gpt-5.5",
              validated_at: "2026-07-27T00:00:00.000Z",
            }),
          );
        }
        if (path === "/host-local/v1/shutdown-if-idle") {
          return Promise.resolve(json({ error: { code: "not_found" } }, 404));
        }
        throw new Error(`Unexpected old Host request: ${path}`);
      };

      const service = new LocalConsoleProjectService({ tuttiHome, fetchImpl });
      const result = await service.openProject(projectId, {
        source: "terminal",
        currentDirectory: tempDir,
        environment: {},
      });

      expect(result).toMatchObject({
        host_update: "deferred_unsupported",
        handoff: {
          kind: "project_open",
          url: `https://relay.example/projects?open=${relayProjectRouteSegment(relayProjectRef)}`,
        },
        project: {
          project_id: projectId,
          status: "online",
          update_required: true,
        },
      });
    });
  }, 15_000);

  it("waits for a stopped Host to exit before returning success", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "stoppable-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      const git = spawnSync("git", ["init", "-b", "tutti/mainline"], {
        cwd: workspaceRoot,
        encoding: "utf8",
        shell: false,
      });
      if (git.status !== 0) {
        throw new Error(git.stderr || "git init failed");
      }
      writeProjectIdentity(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:4371",
        token: "runtime-token",
        workspaceRoot,
      });
      let stopping = false;
      const requests: string[] = [];
      const service = new LocalConsoleProjectService({
        tuttiHome,
        fetchImpl: (input, init) => {
          const url = input instanceof URL ? input : new URL(input);
          requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
          if (url.pathname === "/host-local/v1/shutdown") {
            stopping = true;
            return Promise.resolve(Response.json({ ok: true }, { status: 202 }));
          }
          if (url.pathname === "/health") {
            return Promise.resolve(
              stopping
                ? new Response("stopped", { status: 503 })
                : Response.json({ service: "tutti-host", status: "ok" }),
            );
          }
          return Promise.resolve(new Response("not found", { status: 404 }));
        },
      });

      await expect(
        service.stopProject(projectId, {
          source: "terminal",
          currentDirectory: tempDir,
          environment: {},
        }),
      ).resolves.toEqual({ message: "Stopped stoppable-workspace." });
      expect(requests).toEqual(["POST /host-local/v1/shutdown", "GET /health"]);
    });
  });
});
