import { describe, expect, it } from "vitest";

import { createProjectId } from "@tutti/shared/ids";

import { PUBLISHED_TUTTI_PACKAGE_NAME, parseExactSemver } from "../package-installation/index.js";
import { buildHiddenPackageUpdateProcessPlan } from "./package-update-process.js";
import { createPackageUpdateWorkerInput } from "./package-update-worker.js";

function exact(value: string) {
  const parsed = parseExactSemver(value);
  if (parsed === null) {
    throw new Error(`Invalid test SemVer: ${value}`);
  }
  return parsed;
}

function input() {
  return createPackageUpdateWorkerInput({
    tuttiHome: "/Users/example/.tutti",
    cliEntrypoint: "/opt/npm/bin/tenso",
    installation: {
      packageName: PUBLISHED_TUTTI_PACKAGE_NAME,
      currentVersion: exact("0.1.61"),
      packageRoot: "/opt/npm/lib/node_modules/@xfey/tenso",
      globalRoot: "/opt/npm/lib/node_modules",
      npmExecutable: "/opt/npm/bin/npm",
      nodeExecutable: "/opt/npm/bin/node",
      npmEnvironment: { PATH: "/opt/npm/bin" },
    },
    target: { packageName: PUBLISHED_TUTTI_PACKAGE_NAME, version: exact("0.1.62") },
    restoreProjectIds: [createProjectId()],
    completionEnvironment: {
      HOME: "/Users/example",
      PATH: "/opt/npm/bin:/usr/bin:/bin",
      TUTTI_HOME: "/Users/example/.tutti",
    },
  });
}

describe("package update process plan", () => {
  it("uses an absolute Node executable, fixed argument array, and no shell", () => {
    const value = input();
    expect(buildHiddenPackageUpdateProcessPlan({ input: value, role: "worker" })).toEqual({
      executable: "/opt/npm/bin/node",
      args: ["/opt/npm/bin/tenso", "internal", "package-update-worker"],
      cwd: "/Users/example/.tutti",
      env: value.completion_environment,
      shell: false,
    });
    expect(buildHiddenPackageUpdateProcessPlan({ input: value, role: "completion" })).toMatchObject(
      {
        executable: "/opt/npm/bin/node",
        args: ["/opt/npm/bin/tenso", "internal", "package-update-complete"],
        shell: false,
      },
    );
  });
});
