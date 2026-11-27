import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectId } from "@tutti/shared/ids";
import { createIdempotencyKey, createProjectId, createRelayProjectRef } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  ensureMachineProjectBinding,
  getHostRegistrationSecretPath,
  getMachineRuntimeEndpointPath,
  getProjectLocalStoreRoot,
  writeMachineRuntimeEndpoint,
  updateMachineProjectRelayBinding,
} from "./machine-local.js";
import {
  formatProjectIdForDisplay,
  listRuntimeProjects,
  runArchiveCommand,
  runDoctorCommand,
  runForgetCommand,
  runInviteCommand,
  runStopCommand,
} from "./runtime-commands.js";
import { writeProjectIdentity } from "./project-identity.js";

function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-runtime-commands-"));
  return Promise.resolve(fn(tempDir)).finally(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });
}

function requireProjectId(idsByName: ReadonlyMap<string, ProjectId>, name: string): ProjectId {
  const projectId = idsByName.get(name);
  if (projectId === undefined) {
    throw new Error(`Missing test project id for ${name}`);
  }

  return projectId;
}

function initializeTuttiWorkspace(workspaceRoot: string, projectId: ProjectId): void {
  const result = spawnSync("git", ["init"], {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || "git init failed");
  }

  writeProjectIdentity(workspaceRoot, projectId);
}

describe("runtime command project id display", () => {
  it("rejects Standalone invite generation for a Feishu project before host access", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "feishu-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        surface: "feishu",
      });
      let requested = false;

      await expect(
        runInviteCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          fetchImpl: () => {
            requested = true;
            return Promise.resolve(new Response("unexpected", { status: 500 }));
          },
        }),
      ).rejects.toMatchObject({ code: "project_surface_mismatch" });
      expect(requested).toBe(false);
    });
  });

  it("uses the shortest unique project id prefix for ps-style output", () => {
    const first = "prj_01KABCDE000000000000000000" as ProjectId;
    const second = "prj_01KABCDE100000000000000000" as ProjectId;

    expect(formatProjectIdForDisplay(first, [first, second])).toBe("prj_01KABCDE0");
    expect(formatProjectIdForDisplay(second, [first, second])).toBe("prj_01KABCDE1");
  });

  it("classifies ps rows without mutating missing or replaced machine projects", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const projects: Array<{
        name: string;
        port: number;
        relay?: "connected" | "not_connected";
        connection?: "connecting" | "connected" | "reconnecting" | "unavailable";
        lastConnectedAt?: string;
        nextRetryAt?: string;
        reasonCode?: string;
        workspace?: "matching" | "missing" | "replaced";
        stale?: boolean;
      }> = [
        { name: "online-project", port: 45101, relay: "connected" },
        { name: "relay-down-project", port: 45102, relay: "not_connected" },
        {
          name: "reconnecting-project",
          port: 45106,
          relay: "not_connected",
          connection: "reconnecting",
          lastConnectedAt: "2026-07-17T01:00:00.000Z",
          nextRetryAt: "2026-07-17T01:00:05.000Z",
          reasonCode: "relay_unavailable",
        },
        { name: "recreated-path", port: 45103, relay: "connected", workspace: "replaced" },
        { name: "stale-project", port: 45104, stale: true },
        { name: "missing-project", port: 45105, relay: "connected", workspace: "missing" },
      ];
      const idsByName = new Map<string, ProjectId>();
      const requestedMutations: string[] = [];

      for (const project of projects) {
        const workspaceRoot = join(tempDir, project.name);
        const projectId = createProjectId();
        idsByName.set(project.name, projectId);
        mkdirSync(workspaceRoot, { recursive: true });
        initializeTuttiWorkspace(workspaceRoot, projectId);
        ensureMachineProjectBinding({
          tuttiHome,
          projectId,
          workspaceRoot,
          displayNameSnapshot: project.name,
        });
        const localStoreRoot = getProjectLocalStoreRoot(tuttiHome, projectId);
        writeFileSync(join(localStoreRoot, "tutti.sqlite"), "collaboration truth", "utf8");
        writeFileSync(join(localStoreRoot, "config.toml"), "provider = 'configured'", "utf8");
        mkdirSync(join(localStoreRoot, "skills"), { recursive: true });
        writeFileSync(join(localStoreRoot, "skills", "marker.txt"), "skill", "utf8");
        writeMachineRuntimeEndpoint({
          tuttiHome,
          projectId,
          pid: project.port,
          baseUrl: `http://127.0.0.1:${project.port}`,
          token: `runtime-token-${project.port}`,
          workspaceRoot,
        });
        if (project.workspace === "missing") {
          rmSync(workspaceRoot, { recursive: true, force: true });
        } else if (project.workspace === "replaced") {
          rmSync(workspaceRoot, { recursive: true, force: true });
          mkdirSync(workspaceRoot, { recursive: true });
          initializeTuttiWorkspace(workspaceRoot, createProjectId());
        }
      }

      const fetchImpl = (input: string | URL, init?: RequestInit) => {
        const url = input instanceof URL ? input : new URL(input);
        if (init?.method !== undefined && init.method !== "GET") {
          requestedMutations.push(`${init.method} ${url.pathname}`);
        }
        const project = projects.find((candidate) => String(candidate.port) === url.port);
        if (project === undefined || project.stale === true) {
          return Promise.resolve(new Response("not found", { status: 503 }));
        }

        if (url.pathname === "/health") {
          return Promise.resolve(
            Response.json({
              service: "tutti-host",
              status: "ok",
              version: "0.0.0",
              time: "2026-07-09T00:00:00.000Z",
              readiness: {
                api: "ready",
                store: "ready",
                relay: project.relay ?? "not_connected",
              },
            }),
          );
        }
        if (url.pathname === "/host-local/v1/provider/config") {
          return Promise.resolve(Response.json({ status: "not_configured" }));
        }
        if (url.pathname === "/host-local/v1/launch-status") {
          return Promise.resolve(
            Response.json({
              project_id: requireProjectId(idsByName, project.name),
              ...(project.connection === undefined
                ? {}
                : {
                    relay_connection: {
                      status: project.connection,
                      ...(project.lastConnectedAt === undefined
                        ? {}
                        : { last_connected_at: project.lastConnectedAt }),
                      ...(project.nextRetryAt === undefined
                        ? {}
                        : { next_retry_at: project.nextRetryAt }),
                      ...(project.reasonCode === undefined
                        ? {}
                        : { reason_code: project.reasonCode }),
                    },
                  }),
            }),
          );
        }

        return Promise.resolve(new Response("not found", { status: 404 }));
      };
      const listOptions = {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
        fetchImpl,
      };
      const rows = await listRuntimeProjects(listOptions);

      const statusByProjectId = new Map(rows.map((row) => [row.project_id, row.status]));
      expect(statusByProjectId.get(requireProjectId(idsByName, "online-project"))).toBe("online");
      expect(statusByProjectId.get(requireProjectId(idsByName, "relay-down-project"))).toBe(
        "relay-unavailable",
      );
      expect(statusByProjectId.get(requireProjectId(idsByName, "reconnecting-project"))).toBe(
        "reconnecting",
      );
      expect(statusByProjectId.get(requireProjectId(idsByName, "stale-project"))).toBe("stale");
      expect(statusByProjectId.get(requireProjectId(idsByName, "recreated-path"))).toBe(
        "workspace-replaced",
      );
      expect(statusByProjectId.get(requireProjectId(idsByName, "missing-project"))).toBe(
        "workspace-missing",
      );
      expect(
        rows.find((row) => row.project_id === requireProjectId(idsByName, "reconnecting-project")),
      ).toMatchObject({
        relay_connection_status: "reconnecting",
        last_connected_at: "2026-07-17T01:00:00.000Z",
        next_retry_at: "2026-07-17T01:00:05.000Z",
        relay_reason_code: "relay_unavailable",
      });
      expect(requestedMutations).toEqual([]);
      for (const name of ["recreated-path", "missing-project"]) {
        const projectId = requireProjectId(idsByName, name);
        const localStoreRoot = getProjectLocalStoreRoot(tuttiHome, projectId);
        expect(existsSync(join(localStoreRoot, "tutti.sqlite"))).toBe(true);
        expect(existsSync(join(localStoreRoot, "config.toml"))).toBe(true);
        expect(existsSync(join(localStoreRoot, "skills", "marker.txt"))).toBe(true);
        expect(existsSync(getMachineRuntimeEndpointPath(tuttiHome, projectId))).toBe(true);
        expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
      }
    });
  }, 60_000);

  it("includes binding-only projects only when ps uses --all", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "stopped-project");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Stopped Project",
      });
      const options = {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
      };

      expect(await listRuntimeProjects(options)).toEqual([]);
      expect(await listRuntimeProjects({ ...options, all: true })).toEqual([
        expect.objectContaining({
          project_id: projectId,
          status: "stopped",
        }),
      ]);
    });
  }, 15_000);

  it("uses process TUTTI_HOME when the caller does not inject an environment", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "process-home");
      const workspaceRoot = join(tempDir, "process-env-project");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      const previousTuttiHome = process.env.TUTTI_HOME;
      process.env.TUTTI_HOME = tuttiHome;
      try {
        expect(await listRuntimeProjects({ cwd: tempDir, all: true })).toEqual([
          expect.objectContaining({ project_id: projectId, status: "stopped" }),
        ]);
      } finally {
        if (previousTuttiHome === undefined) {
          delete process.env.TUTTI_HOME;
        } else {
          process.env.TUTTI_HOME = previousTuttiHome;
        }
      }
    });
  }, 15_000);

  it("stops a missing-workspace host while retaining machine-local project state", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "deleted-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
      });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:4371",
        token: "runtime-token",
        workspaceRoot,
      });
      rmSync(workspaceRoot, { recursive: true, force: true });

      const requestedUrls: string[] = [];
      const result = await runStopCommand(projectId, {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
        fetchImpl: (input, init) => {
          const url = input instanceof URL ? input : new URL(input);
          requestedUrls.push(url.pathname);
          expect(init?.method).toBe("POST");
          expect(init?.headers).toMatchObject({
            authorization: "Bearer runtime-token",
          });
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true }), {
              status: 202,
              headers: { "content-type": "application/json" },
            }),
          );
        },
      });

      expect(result).toBe(
        `Stopped deleted-workspace; machine-local state was retained. Use \`tenso forget ${projectId}\` to delete it.`,
      );
      expect(requestedUrls).toEqual(["/host-local/v1/shutdown"]);
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  });

  it("diagnoses a machine-local project after the workspace directory was removed", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "deleted-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
      });
      rmSync(workspaceRoot, { recursive: true, force: true });

      const result = await runDoctorCommand(projectId, {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
        inspectCodexSandbox: () => ({ kind: "ready" }),
      });

      expect(result).toContain("Codex Linux sandbox: ready");
      expect(result).toContain("Project: deleted-workspace");
      expect(result).toContain(`Project ID: ${projectId}`);
      expect(result).toContain("Workspace: missing");
      expect(result).not.toContain("unsafe_project_root");
    });
  });

  it("shows bounded Relay retry diagnostics without exposing the runtime token", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "diagnostic-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:4371",
        token: "runtime-token-must-not-appear",
        workspaceRoot,
      });

      const result = await runDoctorCommand(projectId, {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
        inspectCodexSandbox: () => ({ kind: "ready" }),
        fetchImpl: () =>
          Promise.resolve(
            Response.json({
              project_id: projectId,
              relay_connection: {
                status: "reconnecting",
                last_connected_at: "2026-07-17T01:00:00.000Z",
                next_retry_at: "2026-07-17T01:00:05.000Z",
                reason_code: "relay_unavailable",
              },
            }),
          ),
      });

      expect(result).toContain("Relay: reconnecting");
      expect(result).toContain("Relay last connected: 2026-07-17T01:00:00.000Z");
      expect(result).toContain("Relay next retry: 2026-07-17T01:00:05.000Z");
      expect(result).toContain("Relay reason: relay_unavailable");
      expect(result).not.toContain("runtime-token-must-not-appear");
    });
  }, 15_000);

  it("shows bounded Codex Linux sandbox guidance without raw diagnostics", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "sandbox-diagnostic-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      const readiness = {
        kind: "unavailable",
        reason: "user_namespace_unavailable",
        summary: "Codex Linux sandbox could not create its required user namespace.",
        guidance:
          "Install bubblewrap. On Ubuntu 24.04, also install apparmor-profiles and apparmor-utils and load the distribution bwrap-userns-restrict profile. Then run `tenso doctor` again.",
        diagnostic: "bwrap failed at /private/host/path",
      } as const;

      const result = await runDoctorCommand(projectId, {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
        inspectCodexSandbox: () => readiness,
      });

      expect(result).toContain("Codex Linux sandbox: unavailable (user_namespace_unavailable)");
      expect(result).toContain("Install bubblewrap");
      expect(result).toContain("bwrap-userns-restrict");
      expect(result).not.toContain("/private/host/path");
    });
  });

  it("requires explicit non-interactive confirmation before forget", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "missing-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeFileSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"), "keep");
      rmSync(workspaceRoot, { recursive: true, force: true });

      await expect(
        runForgetCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          interactive: false,
        }),
      ).rejects.toMatchObject({ code: "forget_confirmation_required" });
      expect(existsSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"))).toBe(
        true,
      );
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  });

  it("requires explicit non-interactive confirmation before Relay archive", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "archive-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      updateMachineProjectRelayBinding({
        tuttiHome,
        projectId,
        relayProjectRef: createRelayProjectRef(),
      });

      await expect(
        runArchiveCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          interactive: false,
        }),
      ).rejects.toMatchObject({ code: "archive_confirmation_required" });
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  }, 15_000);

  it("retains all state when interactive Relay archive confirmation is rejected", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "archive-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      updateMachineProjectRelayBinding({
        tuttiHome,
        projectId,
        relayProjectRef: createRelayProjectRef(),
      });

      await expect(
        runArchiveCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          interactive: true,
          confirm: () => Promise.resolve(false),
        }),
      ).rejects.toMatchObject({ code: "archive_rejected" });
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  }, 15_000);

  it("rejects Relay archive when the machine project has no Relay binding", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "archive-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });

      await expect(
        runArchiveCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          yes: true,
        }),
      ).rejects.toMatchObject({ code: "relay_registration_failed" });
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  }, 15_000);

  it("stops a verified host, archives on Relay, and retains all machine-local state", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "archive-workspace");
      const projectId = createProjectId();
      const relayProjectRef = createRelayProjectRef();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      updateMachineProjectRelayBinding({ tuttiHome, projectId, relayProjectRef });
      writeFileSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"), "keep");
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:4371",
        token: "runtime-token",
        workspaceRoot,
      });
      let stopped = false;
      let archivePayload: unknown;
      const requests: string[] = [];
      const fetchImpl = (input: string | URL, init?: RequestInit) => {
        const url = input instanceof URL ? input : new URL(input);
        requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
        if (url.pathname === "/health") {
          return Promise.resolve(
            stopped
              ? new Response("stopped", { status: 503 })
              : Response.json({ service: "tutti-host", status: "ok" }),
          );
        }
        if (url.pathname === "/host-local/v1/launch-status") {
          return Promise.resolve(Response.json({ project_id: projectId }));
        }
        if (url.pathname === "/host-local/v1/shutdown") {
          stopped = true;
          return Promise.resolve(Response.json({ ok: true }, { status: 202 }));
        }
        if (url.pathname === "/host-control/v1/projects/archive") {
          archivePayload = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
          return Promise.resolve(
            Response.json({
              command_id: createIdempotencyKey(),
              disposition: { kind: "archived" },
            }),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      };

      const result = await runArchiveCommand(projectId, {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome, TUTTI_RELAY_URL: "http://127.0.0.1:4370" },
        fetchImpl,
        yes: true,
        now: () => new Date("2026-07-17T01:00:00.000Z"),
      });

      expect(result).toContain(`Archived archive-workspace (${projectId}) on Relay.`);
      expect(requests).toEqual([
        "GET /health",
        "GET /host-local/v1/launch-status",
        "POST /host-local/v1/shutdown",
        "GET /health",
        "POST /host-control/v1/projects/archive",
      ]);
      expect(archivePayload).toMatchObject({
        issued_at: "2026-07-17T01:00:00.000Z",
        payload: {
          project_identity: { project_id: projectId },
          relay_project_ref: relayProjectRef,
        },
      });
      expect(JSON.stringify(archivePayload)).not.toContain("runtime-token");
      expect(existsSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"))).toBe(
        true,
      );
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  }, 15_000);

  it("retains local state when Relay archive fails", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "missing-archive-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      updateMachineProjectRelayBinding({
        tuttiHome,
        projectId,
        relayProjectRef: createRelayProjectRef(),
      });
      writeFileSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"), "keep");
      rmSync(workspaceRoot, { recursive: true, force: true });

      await expect(
        runArchiveCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome, TUTTI_RELAY_URL: "http://127.0.0.1:4370" },
          fetchImpl: () => Promise.reject(new Error("network down with host-secret")),
          yes: true,
        }),
      ).rejects.toMatchObject({ code: "relay_unavailable" });
      expect(existsSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"))).toBe(
        true,
      );
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  }, 15_000);

  it("retains local state when Relay rejects the host archive credential", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "archive-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      updateMachineProjectRelayBinding({
        tuttiHome,
        projectId,
        relayProjectRef: createRelayProjectRef(),
      });

      await expect(
        runArchiveCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome, TUTTI_RELAY_URL: "http://127.0.0.1:4370" },
          fetchImpl: () =>
            Promise.resolve(
              Response.json(
                { error: { code: "forbidden", message: "Forbidden", retryable: false } },
                { status: 403 },
              ),
            ),
          yes: true,
        }),
      ).rejects.toMatchObject({ code: "relay_registration_failed" });
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  }, 15_000);

  it("retains all state when interactive forget confirmation is rejected", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "missing-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeFileSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"), "keep");
      rmSync(workspaceRoot, { recursive: true, force: true });

      await expect(
        runForgetCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          interactive: true,
          confirm: () => Promise.resolve(false),
        }),
      ).rejects.toMatchObject({ code: "forget_rejected" });
      expect(existsSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"))).toBe(
        true,
      );
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  });

  it("forgets a missing-workspace project by full id without changing Relay state", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "missing-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeFileSync(join(getProjectLocalStoreRoot(tuttiHome, projectId), "marker.txt"), "delete");
      rmSync(workspaceRoot, { recursive: true, force: true });

      const result = await runForgetCommand(projectId, {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
        yes: true,
      });

      expect(result).toContain(`Forgot missing-workspace (${projectId}) on this machine.`);
      expect(result).toContain("The Relay project and memberships were not archived.");
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(false);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(false);
    });
  }, 15_000);

  it("safely stops a verified live host before forget", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "live-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:4371",
        token: "runtime-token",
        workspaceRoot,
      });
      let stopped = false;
      const requests: string[] = [];
      const fetchImpl = (input: string | URL, init?: RequestInit) => {
        const url = input instanceof URL ? input : new URL(input);
        requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
        if (url.pathname === "/health") {
          return Promise.resolve(
            stopped
              ? new Response("stopped", { status: 503 })
              : Response.json({ service: "tutti-host", status: "ok" }),
          );
        }
        if (url.pathname === "/host-local/v1/launch-status") {
          expect(init?.headers).toMatchObject({ authorization: "Bearer runtime-token" });
          return Promise.resolve(Response.json({ project_id: projectId }));
        }
        if (url.pathname === "/host-local/v1/shutdown") {
          expect(init?.headers).toMatchObject({ authorization: "Bearer runtime-token" });
          stopped = true;
          return Promise.resolve(Response.json({ ok: true }, { status: 202 }));
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      };

      await runForgetCommand(projectId, {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
        fetchImpl,
        yes: true,
      });

      expect(requests).toEqual([
        "GET /health",
        "GET /host-local/v1/launch-status",
        "POST /host-local/v1/shutdown",
        "GET /health",
      ]);
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(false);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(false);
    });
  }, 15_000);

  it("refuses forget when a verified host cannot be stopped", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "live-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:4371",
        token: "runtime-token",
        workspaceRoot,
      });
      const fetchImpl = (input: string | URL) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.pathname === "/health") {
          return Promise.resolve(Response.json({ service: "tutti-host", status: "ok" }));
        }
        if (url.pathname === "/host-local/v1/launch-status") {
          return Promise.resolve(Response.json({ project_id: projectId }));
        }
        return Promise.resolve(new Response("rejected", { status: 500 }));
      };

      await expect(
        runForgetCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          fetchImpl,
          yes: true,
        }),
      ).rejects.toMatchObject({ code: "existing_server_unhealthy" });
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  }, 15_000);

  it("refuses forget when a reachable host identity is not the target project", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "live-workspace");
      const projectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:4371",
        token: "runtime-token",
        workspaceRoot,
      });
      const otherProjectId = createProjectId();
      const fetchImpl = (input: string | URL) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.pathname === "/health") {
          return Promise.resolve(Response.json({ service: "tutti-host", status: "ok" }));
        }
        return Promise.resolve(Response.json({ project_id: otherProjectId }));
      };

      await expect(
        runForgetCommand(projectId, {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          fetchImpl,
          yes: true,
        }),
      ).rejects.toMatchObject({ code: "existing_server_unhealthy" });
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, projectId))).toBe(true);
    });
  }, 15_000);

  it("targets a replaced project only by id and leaves the new same-path project intact", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "same-project");
      const oldProjectId = createProjectId();
      const newProjectId = createProjectId();
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, oldProjectId);
      ensureMachineProjectBinding({
        tuttiHome,
        projectId: oldProjectId,
        workspaceRoot,
        displayNameSnapshot: "Same Project",
      });
      writeFileSync(join(getProjectLocalStoreRoot(tuttiHome, oldProjectId), "old.txt"), "old");
      rmSync(workspaceRoot, { recursive: true, force: true });
      mkdirSync(workspaceRoot, { recursive: true });
      initializeTuttiWorkspace(workspaceRoot, newProjectId);
      ensureMachineProjectBinding({
        tuttiHome,
        projectId: newProjectId,
        workspaceRoot,
        displayNameSnapshot: "Same Project",
      });
      writeFileSync(join(getProjectLocalStoreRoot(tuttiHome, newProjectId), "new.txt"), "new");
      let confirmation = "";

      await expect(
        runForgetCommand("Same Project", {
          cwd: tempDir,
          env: { TUTTI_HOME: tuttiHome },
          interactive: true,
          confirm: (message) => {
            confirmation = message;
            return Promise.resolve(false);
          },
        }),
      ).rejects.toMatchObject({ code: "forget_rejected" });
      expect(confirmation).toContain(newProjectId);
      expect(confirmation).not.toContain(oldProjectId);

      await runForgetCommand(oldProjectId, {
        cwd: tempDir,
        env: { TUTTI_HOME: tuttiHome },
        yes: true,
      });
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, oldProjectId))).toBe(false);
      expect(existsSync(join(getProjectLocalStoreRoot(tuttiHome, newProjectId), "new.txt"))).toBe(
        true,
      );
      expect(existsSync(getHostRegistrationSecretPath(tuttiHome, newProjectId))).toBe(true);
    });
  }, 15_000);
});
