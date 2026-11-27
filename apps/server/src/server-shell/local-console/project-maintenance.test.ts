import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createProjectId } from "@tutti/shared/ids";
import {
  ensureMachineProjectBinding,
  getProjectLocalStoreRoot,
  readMachineProjectBinding,
  writeMachineRuntimeEndpoint,
} from "../cli/machine-local.js";
import { writeProjectIdentity } from "../cli/project-identity.js";
import { projectHidden, relocateProject, setProjectHidden } from "./project-maintenance.js";

function fixture(
  run: (input: {
    home: string;
    folder: string;
    id: ReturnType<typeof createProjectId>;
    root: string;
  }) => void,
) {
  const root = mkdtempSync(join(tmpdir(), "tenso-maintenance-"));
  const home = join(root, "home"),
    folder = join(root, "project"),
    id = createProjectId();
  mkdirSync(folder);
  expect(spawnSync("git", ["init", "-q"], { cwd: folder }).status).toBe(0);
  writeProjectIdentity(folder, id);
  ensureMachineProjectBinding({
    tuttiHome: home,
    projectId: id,
    workspaceRoot: folder,
    surface: "feishu",
    relayUrl: "https://relay.example",
  });
  try {
    run({ root, home, folder, id });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("local project maintenance", () => {
  it("hides and restores without deleting project history, secrets or files", () =>
    fixture(({ home, folder, id }) => {
      const history = join(getProjectLocalStoreRoot(home, id), "tutti.sqlite");
      writeFileSync(history, "history fixture");
      writeFileSync(join(folder, "README.md"), "project fixture");
      const before = readMachineProjectBinding(home, id);
      setProjectHidden(home, id, true);
      expect(projectHidden(home, id)).toBe(true);
      expect(readFileSync(history, "utf8")).toBe("history fixture");
      expect(readFileSync(join(folder, "README.md"), "utf8")).toBe("project fixture");
      setProjectHidden(home, id, false);
      expect(projectHidden(home, id)).toBe(false);
      expect(readMachineProjectBinding(home, id)).toEqual(before);
    }));
  it("relocates the same identity and preserves authority; response-loss retry is idempotent", () =>
    fixture(({ root, home, folder, id }) => {
      const before = readMachineProjectBinding(home, id)!;
      const target = join(root, "moved");
      renameSync(folder, target);
      relocateProject(home, id, target, folder);
      relocateProject(home, id, target, folder);
      expect(readMachineProjectBinding(home, id)).toMatchObject({
        project_id: id,
        surface_profile: before.surface_profile,
        host_registration_secret_ref: before.host_registration_secret_ref,
        relay_url: before.relay_url,
      });
      expect(readMachineProjectBinding(home, id)?.workspace_root).toContain("/moved");
    }));
  it("rejects another project or a stale selection without changing the binding", () =>
    fixture(({ root, home, folder, id }) => {
      const other = join(root, "other");
      mkdirSync(other);
      spawnSync("git", ["init", "-q"], { cwd: other });
      writeProjectIdentity(other, createProjectId());
      expect(() => relocateProject(home, id, other, folder)).toThrow("project_folder_mismatch");
      const target = join(root, "moved");
      renameSync(folder, target);
      expect(() => relocateProject(home, id, target, "stale")).toThrow("state_changed");
      expect(readMachineProjectBinding(home, id)?.workspace_root).toBe(folder);
      expect(() => setProjectHidden(home, "../../escape", true)).toThrow();
    }));
  it("does not treat unreachable HTTP as proof that a live process is stopped", () =>
    fixture(({ home, folder, id }) => {
      writeMachineRuntimeEndpoint({
        tuttiHome: home,
        projectId: id,
        workspaceRoot: folder,
        pid: process.pid,
        token: "private-test-token",
        baseUrl: "http://127.0.0.1:1",
      });
      expect(() => setProjectHidden(home, id, true)).toThrow("project_must_be_stopped");
      expect(() => relocateProject(home, id, folder, folder)).toThrow("project_must_be_stopped");
    }));
});
