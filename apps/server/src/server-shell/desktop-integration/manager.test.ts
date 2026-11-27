import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  ensureDesktopIntegration,
  inspectDesktopIntegration,
  installDesktopIntegration,
  removeDesktopIntegration,
} from "./manager.js";
import type {
  DesktopEntryInspection,
  DesktopInstallationIdentity,
  DesktopPlatformAdapter,
} from "./platform.js";
import { readDesktopIntegrationRecord } from "./record.js";

const roots: string[] = [];

function createFixture() {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-desktop-manager-"));
  roots.push(tuttiHome);
  let inspection: DesktopEntryInspection = "missing";
  let installs = 0;
  let removals = 0;
  const adapter: DesktopPlatformAdapter = {
    platform: "darwin",
    entryPath: "/Users/test/Applications/Tenso.app",
    inspect: () => inspection,
    install: () => {
      installs += 1;
      inspection = "owned";
    },
    remove: () => {
      removals += 1;
      inspection = "missing";
    },
  };
  const identity: DesktopInstallationIdentity = {
    packageVersion: "1.0.0",
    nodeExecutable: "/opt/node/bin/node",
    cliEntrypoint: "/opt/node/bin/tenso",
  };
  const context = {
    tuttiHome,
    adapter,
    identity,
    now: () => new Date("2026-08-05T00:00:00.000Z"),
  };
  return {
    context,
    setInspection: (value: DesktopEntryInspection) => {
      inspection = value;
    },
    counts: () => ({ installs, removals }),
  };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("desktop integration manager", () => {
  it("installs once and leaves a matching managed entry unchanged", () => {
    const fixture = createFixture();
    expect(ensureDesktopIntegration(fixture.context)).toMatchObject({
      status: "installed",
      changed: true,
    });
    expect(ensureDesktopIntegration(fixture.context)).toMatchObject({
      status: "installed",
      changed: false,
    });
    expect(fixture.counts()).toEqual({ installs: 1, removals: 0 });
  });

  it("records a missing installed entry as removed and does not recreate it automatically", () => {
    const fixture = createFixture();
    ensureDesktopIntegration(fixture.context);
    fixture.setInspection("missing");

    expect(ensureDesktopIntegration(fixture.context)).toMatchObject({
      status: "removed",
      changed: true,
    });
    expect(ensureDesktopIntegration(fixture.context)).toEqual({
      status: "skipped",
      reason_code: "removed",
    });
    expect(readDesktopIntegrationRecord(fixture.context.tuttiHome)?.state).toBe("removed");
    expect(fixture.counts().installs).toBe(1);
  });

  it("restores a removed entry only through explicit install", () => {
    const fixture = createFixture();
    ensureDesktopIntegration(fixture.context);
    fixture.setInspection("missing");
    ensureDesktopIntegration(fixture.context);

    expect(installDesktopIntegration(fixture.context)).toMatchObject({
      status: "installed",
      changed: true,
    });
    expect(readDesktopIntegrationRecord(fixture.context.tuttiHome)?.state).toBe("installed");
    expect(fixture.counts().installs).toBe(2);
  });

  it("updates an owned entry when package identity changes", () => {
    const fixture = createFixture();
    ensureDesktopIntegration(fixture.context);
    fixture.context.identity.packageVersion = "1.1.0";

    expect(ensureDesktopIntegration(fixture.context)).toMatchObject({
      status: "installed",
      changed: true,
    });
    expect(fixture.counts().installs).toBe(2);
  });

  it("never overwrites or removes a conflicting entry", () => {
    const fixture = createFixture();
    fixture.setInspection("conflict");

    expect(ensureDesktopIntegration(fixture.context)).toMatchObject({
      status: "unavailable",
      reason_code: "entry_conflict",
    });
    expect(removeDesktopIntegration(fixture.context)).toMatchObject({
      status: "unavailable",
      reason_code: "entry_conflict",
    });
    expect(fixture.counts()).toEqual({ installs: 0, removals: 0 });
  });

  it("reports and removes only a managed entry", () => {
    const fixture = createFixture();
    installDesktopIntegration(fixture.context);
    expect(inspectDesktopIntegration(fixture.context).status).toBe("installed");
    expect(removeDesktopIntegration(fixture.context)).toMatchObject({
      status: "removed",
      changed: true,
    });
    expect(inspectDesktopIntegration(fixture.context).status).toBe("removed");
    expect(fixture.counts()).toEqual({ installs: 1, removals: 1 });
  });
});
