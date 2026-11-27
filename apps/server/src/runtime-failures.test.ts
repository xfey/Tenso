import { describe, expect, it } from "vitest";

import { safeRuntimeFailureSummary, stableRuntimeFailureCode } from "./runtime-failures.js";

describe("runtime failure projection", () => {
  it("keeps stable codes while excluding arbitrary messages and host paths", () => {
    const error = Object.assign(
      new Error(
        "stderr=/private/var/folders/example/T/tutti-codex sk-test-secret workspace=/Users/ada/project",
      ),
      { code: "process_lifecycle_failed" },
    );

    const summary = safeRuntimeFailureSummary("Procedure", error, "procedure_failed");
    expect(summary).toContain("process_lifecycle_failed");
    expect(summary).not.toContain("/private/var");
    expect(summary).not.toContain("/Users/ada");
    expect(summary).not.toContain("sk-test-secret");
    expect(summary).not.toContain("stderr");
  });

  it("rejects arbitrary error codes from user-visible projection", () => {
    expect(stableRuntimeFailureCode({ code: "/tmp/private" }, "run_failed")).toBe(
      "run_failed",
    );
  });
});
