import { describe, expect, it } from "vitest";

import { formatCliError, formatCliErrorReason, formatLaunchError, LaunchError } from "./errors.js";

describe("CLI error formatting", () => {
  it("formats provider setup cancellation without internal error details", () => {
    const error = new LaunchError(
      "provider_setup_cancelled",
      "Provider setup cancelled.",
      "Run the command again when you are ready.",
    );

    const cliOutput = formatCliError(error);
    const launchOutput = formatLaunchError(error);

    expect(cliOutput).toContain("Tenso command cancelled");
    expect(launchOutput).toContain("Tenso launch cancelled");
    expect(cliOutput).not.toContain("internal_error");
    expect(cliOutput).not.toContain("stack");
    expect(launchOutput).not.toContain("internal_error");
    expect(launchOutput).not.toContain("stack");
  });

  it("formats unexpected errors without stack blobs", () => {
    const error = new Error("Provider failed with sk-proj-1234567890SECRET");
    error.stack = "Error: Provider failed\n    at setup (/Users/example/project/file.ts:1:1)";

    const output = formatCliError(error);

    expect(output).toContain("Code: internal_error");
    expect(output).toContain("[REDACTED:provider_api_key]");
    expect(output).not.toContain("stack");
    expect(output).not.toContain("/Users/example");
    expect(output).not.toContain("sk-proj-1234567890SECRET");
  });

  it("bounds one-line diagnostic reasons", () => {
    const output = formatCliErrorReason(new Error("x".repeat(1_000)));

    expect(output.length).toBeLessThanOrEqual(320);
    expect(output).toMatch(/\.\.\.$/u);
  });

  it("strips stack fields from launch error details", () => {
    const output = formatCliError(
      new LaunchError("existing_server_unhealthy", "Host failed.", "Run `tenso logs`.", {
        diagnostic: {
          message: "failed",
          stack: "Error: failed\n    at /Users/example/project/file.ts:1:1",
        },
      }),
    );

    expect(output).toContain("Detail diagnostic:");
    expect(output).not.toContain("stack");
    expect(output).not.toContain("/Users/example");
  });
});
