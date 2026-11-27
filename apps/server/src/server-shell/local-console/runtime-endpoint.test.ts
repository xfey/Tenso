import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  deleteLocalConsoleRuntimeEndpoint,
  readLocalConsoleRuntimeEndpoint,
  writeLocalConsoleRuntimeEndpoint,
} from "./runtime-endpoint.js";

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "tutti-console-endpoint-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("Local Console runtime endpoint", () => {
  it("writes a private versioned instance record and guards cleanup by token", () => {
    const tuttiHome = temporaryDirectory();
    const endpoint = writeLocalConsoleRuntimeEndpoint({
      tuttiHome,
      instanceId: "instance-id-long-enough-for-tests",
      pid: 123,
      baseUrl: "http://127.0.0.1:43123",
      controlToken: "control-token-that-is-long-enough-for-tests",
      version: "0.1.34",
      entrypoint: "/opt/tutti/cli.js",
      now: () => new Date("2026-07-27T00:00:00.000Z"),
    });
    expect(readLocalConsoleRuntimeEndpoint(tuttiHome)).toEqual(endpoint);

    deleteLocalConsoleRuntimeEndpoint({
      tuttiHome,
      expectedControlToken: "different-control-token-that-is-long-enough",
    });
    expect(readLocalConsoleRuntimeEndpoint(tuttiHome)).toEqual(endpoint);

    deleteLocalConsoleRuntimeEndpoint({
      tuttiHome,
      expectedControlToken: endpoint.control_token,
    });
    expect(readLocalConsoleRuntimeEndpoint(tuttiHome)).toBeNull();
  });

  it("reads schema v1 records for one-time graceful upgrade", () => {
    const tuttiHome = temporaryDirectory();
    const runtimeDirectory = join(tuttiHome, "runtime");
    writeLocalConsoleRuntimeEndpoint({
      tuttiHome,
      instanceId: "temporary-instance-id-for-directory",
      pid: 1,
      baseUrl: "http://127.0.0.1:43123",
      controlToken: "temporary-control-token-long-enough-for-tests",
      version: "0.1.34",
      entrypoint: "/opt/tutti/cli.js",
    });
    const path = join(runtimeDirectory, "local-console.json");
    writeFileSync(
      path,
      `${JSON.stringify({
        schema_version: 1,
        pid: 456,
        base_url: "http://127.0.0.1:43456",
        control_token: "legacy-control-token-that-is-long-enough-for-tests",
        started_at: "2026-07-26T00:00:00.000Z",
      })}\n`,
      "utf8",
    );
    chmodSync(path, 0o600);

    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ schema_version: 1 });
    expect(readLocalConsoleRuntimeEndpoint(tuttiHome)).toMatchObject({
      schema_version: 1,
      pid: 456,
    });
  });
});
