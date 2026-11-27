import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  writeOpenAiApiKeyCredential,
  writeProjectOpenAiProviderConfig,
} from "../../providers/openai/index.js";
import { formatLaunchPreparation, prepareLaunchProject } from "./launch.js";
import { getHostRegistrationSecretPath } from "./machine-local.js";
import {
  readProjectDescription,
  readProjectDisplayName,
  readProjectIdentity,
  writeProjectIdentity,
} from "./project-identity.js";

const LAUNCH_TEST_TIMEOUT_MS = 20_000;

async function withTempDir<T>(fn: (tempDir: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-launch-"));
  try {
    return await fn(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function git(workspaceRoot: string, args: readonly string[]): void {
  const result = spawnSync("git", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    shell: false,
  });

  if (result.status !== 0) {
    throw new Error(result.stderr);
  }
}

describe("launch preparation", () => {
  it(
    "prepares project identity, Git, machine-local binding, and provider prerequisites",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        const tuttiHome = join(tempDir, "home");
        const credentialRef = "cred_openai_default";
        const projectId = createProjectId();

        mkdirSync(workspaceRoot, { recursive: true });
        writeFileSync(join(workspaceRoot, "README.md"), "# Target\n", "utf8");
        git(workspaceRoot, ["init", "-b", "tutti/mainline"]);
        writeProjectIdentity(workspaceRoot, projectId);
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
          validated_at: "2026-04-30T00:00:00.000Z",
        });

        const result = await prepareLaunchProject({
          workspacePath: workspaceRoot,
          yes: true,
          env: {
            TUTTI_HOME: tuttiHome,
            TUTTI_RELAY_URL: "http://127.0.0.1:4370",
            TUTTI_HOST_ENDPOINT_PORT: "4371",
          },
          projectDisplayName: "Do not rename existing",
          projectDescription: "Do not replace existing metadata.",
          now: () => new Date("2026-04-30T00:00:00.000Z"),
        });
        const secretText = readFileSync(
          getHostRegistrationSecretPath(tuttiHome, result.project_id),
          "utf8",
        );

        expect(result).toMatchObject({
          status: "prepared",
          workspace_root: workspaceRoot,
          branch: "tutti/mainline",
          relay_url: "http://127.0.0.1:4370",
          provider_status: "configured",
          project_identity_created: false,
        });
        expect(readProjectIdentity(workspaceRoot)).toMatchObject({
          kind: "present",
          project_id: projectId,
        });
        expect(readProjectDisplayName(workspaceRoot)).toBeNull();
        expect(readProjectDescription(workspaceRoot)).toBeNull();
        expect(existsSync(join(workspaceRoot, ".tutti"))).toBe(false);
        const output = formatLaunchPreparation(result);
        expect(output).toContain("Status: prepared");
        expect(output).not.toContain("Workspace:");
        expect(output).not.toContain("Project:");
        expect(readFileSync(result.machine_local.binding_path, "utf8")).not.toContain(
          (JSON.parse(secretText) as { secret: string }).secret,
        );
        expect(result.machine_local.binding).toMatchObject({
          relay_url: "http://127.0.0.1:4370",
          created_at: "2026-04-30T00:00:00.000Z",
        });
      });
    },
    LAUNCH_TEST_TIMEOUT_MS,
  );

  it(
    "continues preparation when provider configuration is unavailable",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        mkdirSync(workspaceRoot, { recursive: true });
        writeFileSync(join(workspaceRoot, "README.md"), "# Target\n", "utf8");

        const result = await prepareLaunchProject({
          workspacePath: workspaceRoot,
          yes: true,
          env: {
            TUTTI_HOME: join(tempDir, "home"),
          },
          projectDisplayName: "Website MVP",
          projectDescription: "A small website.",
        });

        expect(result.provider_status).toBe("not_configured");
        expect(result.relay_url).toBe("https://tenso.work");
        expect(result.local_diagnostic_endpoint).toBe("http://127.0.0.1:0");
        expect(formatLaunchPreparation(result)).toContain(
          "Local diagnostic endpoint: http://127.0.0.1:<auto>",
        );
        expect(result.provider_config).toEqual({
          status: "not_configured",
        });
        expect(readProjectDisplayName(workspaceRoot)).toBe("Website MVP");
        expect(readProjectDescription(workspaceRoot)).toBe("A small website.");
        expect(result.machine_local.binding.display_name_snapshot).toBe("Website MVP");
      });
    },
    LAUNCH_TEST_TIMEOUT_MS,
  );

  it(
    "does not write project identity when Git bootstrap confirmation is rejected",
    async () => {
      await withTempDir(async (tempDir) => {
        const workspaceRoot = join(tempDir, "workspace");
        mkdirSync(workspaceRoot, { recursive: true });
        writeFileSync(join(workspaceRoot, "README.md"), "# Target\n", "utf8");

        await expect(
          prepareLaunchProject({
            workspacePath: workspaceRoot,
            env: {
              TUTTI_HOME: join(tempDir, "home"),
            },
            confirm: () => false,
          }),
        ).rejects.toMatchObject({
          code: "git_bootstrap_failed",
        });

        expect(existsSync(join(workspaceRoot, ".tutti"))).toBe(false);
        expect(readProjectIdentity(workspaceRoot)).toEqual({ kind: "missing" });
      });
    },
    LAUNCH_TEST_TIMEOUT_MS,
  );
});
