import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  RelayHostControlClientError,
  type RegisterRelayHostConnectionOptions,
} from "@tutti/relay-client";
import { createHostConnectionRef, createProjectId, createRelayProjectRef } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  ensureMachineProjectBinding,
  getFeishuOwnerAccountHandoffPath,
  writeFeishuOwnerAccountHandoff,
} from "./machine-local.js";
import { registerHostWithRelay, relayErrorToLaunchError } from "./relay-registration.js";
import { writeProjectDisplayName, writeProjectIdentity } from "./project-identity.js";

function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-relay-registration-"));
  return Promise.resolve(fn(tempDir)).finally(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });
}

describe("host Relay registration", () => {
  it("preserves a Relay surface conflict as an explicit launch error", () => {
    const result = relayErrorToLaunchError(
      new RelayHostControlClientError(
        "relay_registration_failed",
        "Relay rejected host registration",
        false,
        409,
        "project_surface_conflict",
      ),
      "https://tenso.work",
    );

    expect(result).toMatchObject({ code: "project_surface_conflict" });
  });

  it("uses a fresh command id for every reuse_active registration", async () => {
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
      writeProjectDisplayName(workspaceRoot, "Registration Test");
      ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Registration Test",
      });
      const captured: RegisterRelayHostConnectionOptions[] = [];
      const registrar = (options: RegisterRelayHostConnectionOptions) => {
        captured.push(options);
        return Promise.resolve({
          command_id: options.commandId as NonNullable<typeof options.commandId>,
          disposition: { kind: "registered" as const },
          result: {
            relay_project: {
              relay_project_ref: relayProjectRef,
              display_name: "Registration Test",
              host_status: "online" as const,
            },
            host_connection: {
              host_connection_ref: createHostConnectionRef(),
              relay_project_ref: relayProjectRef,
              status: "registered" as const,
              heartbeat_interval_ms: 15_000,
              tunnel_url: "ws://127.0.0.1:4370/host-control/v1/tunnel",
              connected_at: "2026-07-17T00:00:00.000Z",
            },
            join_token: {
              expires_at: "2026-07-18T00:00:00.000Z",
              reusable: true as const,
              state: "active" as const,
              visibility: "not_recoverable" as const,
            },
            host_connection_token: "visible-once-connection-token",
          },
        });
      };
      const preparation = {
        tutti_home: tuttiHome,
        project_id: projectId,
        workspace_root: workspaceRoot,
        relay_url: "http://127.0.0.1:4370",
      };

      const first = await registerHostWithRelay({
        preparation,
        fetchImpl: fetch,
        registerRelayHostConnection: registrar,
        serverVersion: "0.0.0",
        joinTokenMode: "reuse_active",
      });
      const second = await registerHostWithRelay({
        preparation,
        fetchImpl: fetch,
        registerRelayHostConnection: registrar,
        serverVersion: "0.0.0",
        joinTokenMode: "reuse_active",
      });

      expect(captured.map((options) => options.joinToken?.mode)).toEqual([
        "reuse_active",
        "reuse_active",
      ]);
      expect(captured[0]?.commandId).toBeDefined();
      expect(captured[1]?.commandId).toBeDefined();
      expect(captured[0]?.capabilities).toEqual({
        collaboration_lifecycle_v1: true,
        request_status_v1: true,
        feishu_supporting_reads_v1: true,
        integration_source_ingestion_v1: true,
        integration_development_bot_v1: true,
        integration_clarification_v1: true,
        integration_external_references_v1: true,
        integration_attachment_ingestion_v1: true,
        integration_managed_reference_ingestion_v1: true,
        integration_outbound_v1: true,
        integration_approval_decision_v1: true,
      });
      expect(captured[1]?.capabilities).toEqual({
        collaboration_lifecycle_v1: true,
        request_status_v1: true,
        feishu_supporting_reads_v1: true,
        integration_source_ingestion_v1: true,
        integration_development_bot_v1: true,
        integration_clarification_v1: true,
        integration_external_references_v1: true,
        integration_attachment_ingestion_v1: true,
        integration_managed_reference_ingestion_v1: true,
        integration_outbound_v1: true,
        integration_approval_decision_v1: true,
      });
      expect(captured[0]?.commandId).not.toBe(captured[1]?.commandId);
      expect(first.summary.host_connection_ref).not.toBe(second.summary.host_connection_ref);
      expect(first.summary.join_url).toBeUndefined();
      expect(first.heartbeatIntervalMs).toBe(15_000);
      expect(second.heartbeatIntervalMs).toBe(15_000);
    });
  }, 30_000);

  it("keeps the registration lifecycle mode for Feishu without requiring a join token", async () => {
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
      writeProjectDisplayName(workspaceRoot, "Feishu Registration Test");
      const machineLocal = ensureMachineProjectBinding({
        tuttiHome,
        projectId,
        workspaceRoot,
        displayNameSnapshot: "Feishu Registration Test",
        surface: "feishu",
      });
      const accountHandoffToken = "feishu_owner_account_handoff_fixture_123456789";
      writeFeishuOwnerAccountHandoff({
        tuttiHome,
        projectId,
        token: accountHandoffToken,
        expiresAt: "2026-08-26T00:15:00.000Z",
        now: new Date("2026-08-26T00:00:00.000Z"),
      });
      let captured: RegisterRelayHostConnectionOptions | undefined;

      const result = await registerHostWithRelay({
        preparation: {
          tutti_home: tuttiHome,
          project_id: projectId,
          workspace_root: workspaceRoot,
          relay_url: "http://127.0.0.1:4370",
          machine_local: machineLocal,
        },
        fetchImpl: fetch,
        registerRelayHostConnection: (options) => {
          captured = options;
          return Promise.resolve({
            command_id: options.commandId as NonNullable<typeof options.commandId>,
            disposition: { kind: "registered" as const },
            result: {
              relay_project: {
                relay_project_ref: relayProjectRef,
                display_name: "Feishu Registration Test",
                host_status: "online" as const,
                surface_profile: { kind: "feishu" as const, version: 1 as const },
              },
              host_connection: {
                host_connection_ref: createHostConnectionRef(),
                relay_project_ref: relayProjectRef,
                status: "registered" as const,
                heartbeat_interval_ms: 15_000,
                tunnel_url: "ws://127.0.0.1:4370/host-control/v1/tunnel",
                connected_at: "2026-08-26T00:00:00.000Z",
              },
              host_connection_token: "visible-once-connection-token",
              feishu_setup: {
                state: "pairing_required" as const,
                pairing_code: "ABCDEFGHJKLMNPQRSTUV",
                command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
                expires_at: "2026-08-26T00:10:00.000Z",
                visibility: "visible_once" as const,
              },
            },
          });
        },
        serverVersion: "0.0.0",
        joinTokenMode: "rotate",
        now: () => new Date("2026-08-26T00:00:00.000Z"),
      });

      expect(captured?.surfaceProfile).toEqual({ kind: "feishu", version: 1 });
      expect(captured?.joinToken).toEqual({ mode: "rotate" });
      expect(captured?.accountHandoffToken).toBe(accountHandoffToken);
      expect(existsSync(getFeishuOwnerAccountHandoffPath(tuttiHome, projectId))).toBe(false);
      expect(result.summary.surface_profile).toEqual({ kind: "feishu", version: 1 });
      expect(result.summary.join_url).toBeUndefined();
      expect(result.summary.join_url_visibility).toBe("not_recoverable");
      expect(result.summary.feishu_setup).toMatchObject({
        state: "pairing_required",
        command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
      });
    });
  }, 30_000);
});
