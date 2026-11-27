import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  desktopIntegrationRecordPath,
  parseDesktopIntegrationRecord,
  readDesktopIntegrationRecord,
  writeDesktopIntegrationRecord,
  type DesktopIntegrationRecord,
} from "./record.js";

const roots: string[] = [];

function createRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "tutti-desktop-record-"));
  roots.push(root);
  return root;
}

function fixture(): DesktopIntegrationRecord {
  return {
    schema_version: 1,
    state: "installed",
    platform: "darwin",
    entry_path: "/Users/test/Applications/Tenso.app",
    protocol: "tenso",
    package_version: "1.2.3",
    node_executable: "/opt/node/bin/node",
    cli_entrypoint: "/opt/node/bin/tenso",
    updated_at: "2026-08-05T00:00:00.000Z",
  };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("desktop integration record", () => {
  it("does not reuse or overwrite the previous product's desktop state", () => {
    const root = createRoot();
    mkdirSync(join(root, "desktop"));
    const previousPath = join(root, "desktop", "integration.json");
    const previous = JSON.stringify({ ...fixture(), protocol: "tutti", state: "removed" });
    writeFileSync(previousPath, previous);

    expect(readDesktopIntegrationRecord(root)).toBeNull();
    expect(() => parseDesktopIntegrationRecord(JSON.parse(previous))).toThrow("record is invalid");
    writeDesktopIntegrationRecord(root, fixture());
    expect(readDesktopIntegrationRecord(root)).toEqual(fixture());
    expect(readFileSync(previousPath, "utf8")).toBe(previous);
  });

  it("parses the strict versioned shape", () => {
    expect(parseDesktopIntegrationRecord(fixture())).toEqual(fixture());
    expect(() => parseDesktopIntegrationRecord({ ...fixture(), extra: true })).toThrow(
      "record is invalid",
    );
    expect(() => parseDesktopIntegrationRecord({ ...fixture(), state: "unknown" })).toThrow(
      "record is invalid",
    );
  });

  it("writes atomically with private directory and file modes", () => {
    const root = createRoot();
    writeDesktopIntegrationRecord(root, fixture());
    const path = desktopIntegrationRecordPath(root);

    expect(readDesktopIntegrationRecord(root)).toEqual(fixture());
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("fails closed on malformed durable state", () => {
    const root = createRoot();
    writeDesktopIntegrationRecord(root, fixture());
    const path = desktopIntegrationRecordPath(root);
    writeFileSync(path, `${JSON.stringify({ ...fixture(), protocol: "other" })}\n`, "utf8");

    expect(() => readDesktopIntegrationRecord(root)).toThrow("record is invalid");
    expect(readFileSync(path, "utf8")).toContain('"protocol":"other"');
  });
});
