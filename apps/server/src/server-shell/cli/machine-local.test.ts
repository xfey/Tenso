import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId, createRelayProjectRef } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  deleteMachineRuntimeEndpoint,
  deleteFeishuOwnerAccountHandoff,
  ensureMachineProjectBinding,
  getFeishuOwnerAccountHandoffPath,
  getHostRegistrationSecretPath,
  readHostRegistrationSecret,
  readFeishuOwnerAccountHandoff,
  readMachineRuntimeEndpoint,
  readMachineProjectBinding,
  updateMachineProjectDisplayNameSnapshot,
  updateMachineProjectRelayBinding,
  writeFeishuOwnerAccountHandoff,
  writeMachineRuntimeEndpoint,
} from "./machine-local.js";

function withTempDir<T>(fn: (tempDir: string) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-machine-local-"));
  try {
    return fn(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("machine-local launch binding", () => {
  it("keeps the Feishu Owner handoff in a private short-lived file", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const projectId = createProjectId();
      const token = "feishu_owner_account_handoff_fixture_123456789";
      const path = getFeishuOwnerAccountHandoffPath(tuttiHome, projectId);
      writeFeishuOwnerAccountHandoff({
        tuttiHome,
        projectId,
        token,
        expiresAt: "2026-08-26T00:15:00.000Z",
        now: new Date("2026-08-26T00:00:00.000Z"),
      });

      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(
        readFeishuOwnerAccountHandoff(tuttiHome, projectId, new Date("2026-08-26T00:01:00Z")),
      ).toMatchObject({ token, project_id: projectId });
      expect(
        readFeishuOwnerAccountHandoff(tuttiHome, projectId, new Date("2026-08-26T00:16:00Z")),
      ).toBeNull();
      expect(existsSync(path)).toBe(false);

      writeFeishuOwnerAccountHandoff({
        tuttiHome,
        projectId,
        token,
        expiresAt: "2026-08-26T00:30:00.000Z",
        now: new Date("2026-08-26T00:20:00.000Z"),
      });
      deleteFeishuOwnerAccountHandoff(tuttiHome, projectId);
      expect(existsSync(path)).toBe(false);
    });
  });

  it("writes binding.json with a host registration secret ref only", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const result = ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Launch Room",
        now: () => new Date("2026-04-30T00:00:00.000Z"),
      });
      const secretFile = JSON.parse(
        readFileSync(getHostRegistrationSecretPath(tuttiHome, projectId), "utf8"),
      ) as { secret: string };
      const bindingText = readFileSync(result.binding_path, "utf8");

      expect(result.host_registration_secret_created).toBe(true);
      expect(result.binding).toMatchObject({
        project_id: projectId,
        surface_profile: { kind: "standalone", version: 1 },
        workspace_root: workspaceRoot,
        display_name_snapshot: "Launch Room",
        host_registration_secret_ref: `host_registration:${projectId}`,
        created_at: "2026-04-30T00:00:00.000Z",
      });
      expect(bindingText).not.toContain(secretFile.secret);
      expect(bindingText).not.toContain("host_registration_secret_v1");
      expect(readMachineProjectBinding(tuttiHome, projectId)).toEqual(result.binding);
      expect(readHostRegistrationSecret(tuttiHome, projectId)).toMatchObject({
        kind: "host_registration_secret_v1",
        project_id: projectId,
        secret: secretFile.secret,
      });
    });
  });

  it("reads a legacy binding without a surface as standalone", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const result = ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      const raw = JSON.parse(readFileSync(result.binding_path, "utf8")) as Record<string, unknown>;
      delete raw.surface_profile;
      writeFileSync(result.binding_path, `${JSON.stringify(raw, null, 2)}\n`);

      expect(readMachineProjectBinding(tuttiHome, projectId)?.surface_profile).toEqual({
        kind: "standalone",
        version: 1,
      });
    });
  });

  it("persists an explicit Feishu surface and rejects implicit surface migration", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const result = ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        surface: "feishu",
      });

      expect(result.binding.surface_profile).toEqual({ kind: "feishu", version: 1 });
      expect(() =>
        ensureMachineProjectBinding({
          tuttiHome,
          projectId,
          workspaceRoot,
          surface: "standalone",
        }),
      ).toThrowError(expect.objectContaining({ code: "project_surface_conflict" }));
    });
  });

  it("reuses the same secret ref on repeated launch preparation", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const first = ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        relayUrl: "https://first.example",
        now: () => new Date("2026-04-30T00:00:00.000Z"),
      });
      const second = ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        relayUrl: "https://second.example",
        now: () => new Date("2026-05-01T00:00:00.000Z"),
      });

      expect(second.host_registration_secret_created).toBe(false);
      expect(second.host_registration_secret_ref).toBe(first.host_registration_secret_ref);
      expect(second.binding.created_at).toBe("2026-04-30T00:00:00.000Z");
      expect(second.binding.updated_at).toBe("2026-05-01T00:00:00.000Z");
      expect(second.binding.relay_url).toBe("https://second.example");
    });
  });

  it("preserves and explicitly updates the display-name snapshot", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Initial Name",
      });

      const repeated = ensureMachineProjectBinding({ tuttiHome, projectId, workspaceRoot });
      expect(repeated.binding.display_name_snapshot).toBe("Initial Name");

      const updated = updateMachineProjectDisplayNameSnapshot({
        tuttiHome,
        projectId,
        displayName: "Updated Name",
        now: () => new Date("2026-07-17T00:00:00.000Z"),
      });
      expect(updated.display_name_snapshot).toBe("Updated Name");
      expect(updated.updated_at).toBe("2026-07-17T00:00:00.000Z");
      expect(readMachineProjectBinding(tuttiHome, projectId)).toEqual(updated);
    });
  });

  it("rejects conflicting workspace roots for the same project binding", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const projectId = createProjectId();
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot: join(tempDir, "workspace-a"),
      });

      expect(() =>
        ensureMachineProjectBinding({
          tuttiHome,
          projectId,
          workspaceRoot: join(tempDir, "workspace-b"),
        }),
      ).toThrow("already bound to a different workspace root");
    });
  });

  it("allows an explicit workspace root takeover for an existing binding", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const projectId = createProjectId();
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot: join(tempDir, "workspace-a"),
      });

      const result = ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot: join(tempDir, "workspace-b"),
        allowWorkspaceRootTakeover: true,
      });

      expect(result.binding.workspace_root).toBe(join(tempDir, "workspace-b"));
      expect(readMachineProjectBinding(tuttiHome, projectId)).toEqual(result.binding);
    });
  });

  it("writes and reads the runtime endpoint as machine-local non-canonical metadata", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const record = writeMachineRuntimeEndpoint({
        tuttiHome,
        projectId,
        pid: 1234,
        baseUrl: "http://127.0.0.1:4371",
        token: "local-control-token",
        workspaceRoot,
        now: () => new Date("2026-04-30T00:00:00.000Z"),
      });

      expect(record).toEqual({
        project_id: projectId,
        pid: 1234,
        base_url: "http://127.0.0.1:4371",
        token: "local-control-token",
        workspace_root: workspaceRoot,
        updated_at: "2026-04-30T00:00:00.000Z",
      });
      expect(readMachineRuntimeEndpoint(tuttiHome, projectId)).toEqual(record);
      expect(
        deleteMachineRuntimeEndpoint({
          tuttiHome,
          projectId,
          expectedToken: "wrong-token",
        }),
      ).toBe(false);
      expect(
        deleteMachineRuntimeEndpoint({
          tuttiHome,
          projectId,
          expectedToken: "local-control-token",
        }),
      ).toBe(true);
      expect(readMachineRuntimeEndpoint(tuttiHome, projectId)).toBe(null);
    });
  });

  it("updates binding with Relay project ref without writing host secret", () => {
    withTempDir((tempDir) => {
      const tuttiHome = join(tempDir, "home");
      const workspaceRoot = join(tempDir, "workspace");
      const projectId = createProjectId();
      const relayProjectRef = createRelayProjectRef();
      const initial = ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        now: () => new Date("2026-04-30T00:00:00.000Z"),
      });
      const secret = readHostRegistrationSecret(tuttiHome, projectId).secret;

      const updated = updateMachineProjectRelayBinding({
        tuttiHome,
        projectId,
        relayProjectRef,
        now: () => new Date("2026-05-12T00:00:00.000Z"),
      });
      const bindingText = readFileSync(initial.binding_path, "utf8");

      expect(updated).toMatchObject({
        project_id: projectId,
        workspace_root: workspaceRoot,
        relay_project_ref: relayProjectRef,
        host_registration_secret_ref: `host_registration:${projectId}`,
        updated_at: "2026-05-12T00:00:00.000Z",
      });
      expect(bindingText).toContain(relayProjectRef);
      expect(bindingText).not.toContain(secret);
    });
  });
});
