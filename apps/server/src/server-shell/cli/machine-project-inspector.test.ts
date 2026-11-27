import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createProjectId, type ProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  classifyMachineProjectManagement,
  createMachineProjectInspectionIndex,
  inspectMachineProject,
  inspectMachineProjectInventories,
  inspectMachineProjects,
  listMachineProjectIds,
} from "./machine-project-inspector.js";
import {
  ensureMachineProjectBinding,
  getMachineProjectBindingPath,
  getMachineRuntimeEndpointPath,
  getProjectLocalStoreRoot,
  writeMachineRuntimeEndpoint,
} from "./machine-local.js";
import { writeProjectDisplayName, writeProjectIdentity } from "./project-identity.js";

function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-machine-project-inspector-"));
  return Promise.resolve(fn(tempDir)).finally(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });
}

function gitInit(workspaceRoot: string, projectId: ProjectId, displayName?: string): void {
  mkdirSync(workspaceRoot, { recursive: true });
  const result = spawnSync("git", ["init", "-b", "tutti/mainline"], {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || "git init failed");
  }
  writeProjectIdentity(workspaceRoot, projectId);
  if (displayName !== undefined) {
    writeProjectDisplayName(workspaceRoot, displayName);
  }
}

function hostFetch(options: {
  projectId: ProjectId;
  relay?: "connected" | "not_connected";
  statusProjectId?: ProjectId;
  version?: string;
}) {
  return (input: string | URL): Promise<Response> => {
    const url = input instanceof URL ? input : new URL(input);
    if (url.pathname === "/health") {
      return Promise.resolve(
        Response.json({
          service: "tutti-host",
          status: "ok",
          ...(options.version === undefined ? {} : { version: options.version }),
          readiness: {
            api: "ready",
            store: "ready",
            relay: options.relay ?? "not_connected",
          },
        }),
      );
    }
    if (url.pathname === "/host-local/v1/launch-status") {
      return Promise.resolve(
        Response.json({ project_id: options.statusProjectId ?? options.projectId }),
      );
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };
}

describe("machine project inspector", { timeout: 30_000 }, () => {
  it("reads matching stopped projects without mutating their machine-local state", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      gitInit(workspaceRoot, projectId, "Current Project Name");
      const binding = ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Snapshot Name",
      });
      const before = readFileSync(binding.binding_path, "utf8");

      const inspection = await inspectMachineProject(projectId, { tuttiHome });

      expect(inspection.binding.kind).toBe("valid");
      expect(inspection.endpoint.kind).toBe("missing");
      expect(inspection.workspace).toEqual({
        kind: "matching",
        display_name: "Current Project Name",
      });
      expect(inspection.host).toEqual({ kind: "stopped" });
      expect(inspection.relay).toBe("unknown");
      expect(inspection.display_name).toBe("Current Project Name");
      expect(classifyMachineProjectManagement(inspection)).toEqual({
        kind: "managed_stopped",
      });
      expect(readFileSync(binding.binding_path, "utf8")).toBe(before);
    });
  });

  it("keeps missing workspaces and uses the binding display-name snapshot", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "missing-workspace");
      const projectId = createProjectId();
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Missing Project",
      });

      const inspection = await inspectMachineProject(projectId, { tuttiHome });

      expect(inspection.workspace).toEqual({ kind: "missing" });
      expect(inspection.host).toEqual({ kind: "stopped" });
      expect(inspection.display_name).toBe("Missing Project");
      expect(classifyMachineProjectManagement(inspection)).toEqual({
        kind: "excluded_unavailable",
        project_status: "workspace-missing",
      });
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
    });
  });

  it("classifies reused paths as replaced without reading the new project display name", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "reused-workspace");
      const oldProjectId = createProjectId();
      const newProjectId = createProjectId();
      ensureMachineProjectBinding({
        tuttiHome,
        projectId: oldProjectId,
        workspaceRoot,
        displayNameSnapshot: "Old Project",
      });
      gitInit(workspaceRoot, newProjectId, "New Project");

      const inspection = await inspectMachineProject(oldProjectId, { tuttiHome });

      expect(inspection.workspace).toEqual({
        kind: "replaced",
        actual_project_id: newProjectId,
      });
      expect(inspection.display_name).toBe("Old Project");
    });
  });

  it("reports invalid binding and endpoint records without deleting them", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const projectId = createProjectId();
      const bindingPath = getMachineProjectBindingPath(tuttiHome, projectId);
      const endpointPath = getMachineRuntimeEndpointPath(tuttiHome, projectId);
      mkdirSync(dirname(bindingPath), { recursive: true });
      mkdirSync(dirname(endpointPath), { recursive: true });
      writeFileSync(bindingPath, '{"project_id":"wrong"}\n', "utf8");
      writeFileSync(endpointPath, '{"project_id":"wrong"}\n', "utf8");

      const inspection = await inspectMachineProject(projectId, { tuttiHome });

      expect(inspection.binding).toEqual({ kind: "invalid", reason_code: "invalid_binding" });
      expect(inspection.endpoint).toEqual({ kind: "invalid", reason_code: "invalid_endpoint" });
      expect(inspection.workspace).toEqual({
        kind: "unreadable",
        reason_code: "workspace_root_unavailable",
      });
      expect(inspection.host).toEqual({ kind: "stale", reason_code: "invalid_endpoint" });
      expect(readFileSync(bindingPath, "utf8")).toContain("wrong");
      expect(readFileSync(endpointPath, "utf8")).toContain("wrong");
    });
  });

  it("verifies running host identity and Relay readiness through local control", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "online-workspace");
      const projectId = createProjectId();
      gitInit(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:45101",
        token: "runtime-token",
        workspaceRoot,
      });

      const inspection = await inspectMachineProject(projectId, {
        tuttiHome,
        fetchImpl: hostFetch({ projectId, relay: "connected", version: "0.1.33" }),
      });

      expect(inspection.host).toEqual({
        kind: "running",
        identity_verified: true,
        version: "0.1.33",
        relay_readiness: "connected",
      });
      expect(inspection.relay).toBe("connected");
    });
  });

  it("classifies unreachable endpoint leases as stale", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "stale-workspace");
      const projectId = createProjectId();
      gitInit(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:45103",
        token: "runtime-token",
        workspaceRoot,
      });

      const inspection = await inspectMachineProject(projectId, {
        tuttiHome,
        fetchImpl: () => Promise.resolve(new Response("unavailable", { status: 503 })),
      });

      expect(inspection.host).toEqual({ kind: "stale", reason_code: "unreachable" });
      expect(inspection.relay).toBe("unknown");
      expect(existsSync(getProjectLocalStoreRoot(tuttiHome, projectId))).toBe(true);
    });
  });

  it("detects endpoint records that resolve to another Tenso host", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const otherProjectId = createProjectId();
      gitInit(workspaceRoot, projectId);
      ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:45102",
        token: "runtime-token",
        workspaceRoot,
      });

      const inspection = await inspectMachineProject(projectId, {
        tuttiHome,
        fetchImpl: hostFetch({ projectId, statusProjectId: otherProjectId }),
      });

      expect(inspection.host).toEqual({
        kind: "identity_mismatch",
        actual_project_id: otherProjectId,
      });
      expect(inspection.relay).toBe("unknown");
    });
  });

  it("enumerates all valid project directory ids", async () => {
    await withTempDir(async (tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const first = createProjectId();
      const second = createProjectId();
      ensureMachineProjectBinding({
        tuttiHome,
        projectId: first,
        workspaceRoot: join(tempDir, "first"),
      });
      ensureMachineProjectBinding({
        tuttiHome,
        projectId: second,
        workspaceRoot: join(tempDir, "second"),
      });
      mkdirSync(join(tuttiHome, "projects", "not-a-project"), { recursive: true });

      expect(listMachineProjectIds(tuttiHome)).toEqual([first, second].sort());
      const inspections = await inspectMachineProjects({ tuttiHome });
      expect(inspections.map((inspection) => inspection.project_id)).toEqual(
        [first, second].sort(),
      );
      const index = createMachineProjectInspectionIndex(inspections);
      expect(index.by_project_id.get(first)?.project_id).toBe(first);
      expect(index.by_normalized_workspace_root.size).toBe(2);
      expect(index.by_alias.get("first")).toBeUndefined();
    });
  });

  it("indexes aliases only for identity-matching workspaces", async () => {
    await withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const matchingRoot = join(tempDir, "matching-workspace");
      const replacedRoot = join(tempDir, "replaced-workspace");
      const matchingProjectId = createProjectId();
      const replacedProjectId = createProjectId();
      gitInit(matchingRoot, matchingProjectId, "Shared Name");
      gitInit(replacedRoot, createProjectId(), "Shared Name");
      ensureMachineProjectBinding({
        tuttiHome,
        projectId: matchingProjectId,
        workspaceRoot: matchingRoot,
        displayNameSnapshot: "Shared Name",
      });
      ensureMachineProjectBinding({
        tuttiHome,
        projectId: replacedProjectId,
        workspaceRoot: replacedRoot,
        displayNameSnapshot: "Shared Name",
      });

      const inspections = inspectMachineProjectInventories(tuttiHome);
      const index = createMachineProjectInspectionIndex(inspections);

      expect(index.by_alias.get("shared name")?.map((entry) => entry.project_id)).toEqual([
        matchingProjectId,
      ]);
      expect(index.by_alias.get("matching-workspace")?.[0]?.project_id).toBe(matchingProjectId);
      expect(index.by_alias.get("replaced-workspace")).toBeUndefined();
    });
  });
});
