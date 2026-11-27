import { expect, it, vi } from "vitest";
import { createProjectId } from "@tutti/shared/ids";
import { spawnDetachedHost, waitForManagedHostReady } from "../cli/managed-host.js";
import { resolveManagedProjectContext } from "../cli/project-resolver.js";
import { restorePackageUpdateHosts } from "./package-update-hosts.js";

vi.mock("../cli/machine-project-inspector.js", () => ({
  inspectMachineProject: vi.fn(() => Promise.resolve({ host: { kind: "stopped" } })),
}));
vi.mock("../cli/project-resolver.js", () => ({ resolveManagedProjectContext: vi.fn() }));
vi.mock("../managed-access/project-provider.js", () => ({
  hasProjectModelConfiguration: vi.fn(() => true),
}));
vi.mock("../cli/managed-host.js", () => ({
  spawnDetachedHost: vi.fn(() => ({ startup_attempt_ref: "test-startup" })),
  waitForManagedHostReady: vi.fn(() => Promise.resolve()),
}));

it("restores each saved Relay origin without leaking it into other project restores", async () => {
  const ids = [createProjectId(), createProjectId(), createProjectId()].sort();
  const origins = ["https://first.example.test", "http://127.0.0.1:4370", undefined];
  vi.mocked(resolveManagedProjectContext).mockImplementation(({ target }) => {
    const origin = origins[ids.findIndex((id) => id === target)];
    return {
      workspace_root: `/test/${target}`,
      workspace_exists: true,
      binding: origin ? { relay_url: origin } : null,
      provider_config: {},
    } as ReturnType<typeof resolveManagedProjectContext>;
  });
  const env = { TUTTI_RELAY_URL: "https://fallback.example.test", PATH: "/test/bin" };
  expect(
    await restorePackageUpdateHosts({ tuttiHome: "/test/home", projectIds: ids, env }),
  ).toEqual({
    restored_project_ids: ids,
    failed_project_ids: [],
  });
  expect(vi.mocked(spawnDetachedHost).mock.calls.map(([options]) => options.env)).toEqual(
    origins.map((origin) => ({
      ...env,
      TUTTI_HOME: "/test/home",
      TUTTI_RELAY_URL: origin ?? env.TUTTI_RELAY_URL,
    })),
  );
  expect(env.TUTTI_RELAY_URL).toBe("https://fallback.example.test");
  for (const [options] of vi.mocked(waitForManagedHostReady).mock.calls) {
    expect(options.inviteMode).toBe("preserve");
  }
});
