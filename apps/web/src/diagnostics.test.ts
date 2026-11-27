import { beforeEach, expect, it } from "vitest";
import { clearDiagnostics, diagnosticSummary, recordDiagnostic } from "./diagnostics.js";

beforeEach(clearDiagnostics);
it("copies an allowlist rather than exception text, URLs, paths or unknown codes", () => {
  recordDiagnostic(
    {
      code: "secret_fixture",
      diagnosticId: "private-token",
      stage: "/Users/private",
      release: "secret",
      status: 401,
    },
    "login",
  );
  recordDiagnostic(
    { code: "skill_state_changed", diagnosticId: "fdiag_" + "a".repeat(32) },
    "upload",
  );
  const text = diagnosticSummary({ version: "0.1.140", build: "114001", language: "zh-Hans" });
  expect(text).not.toMatch(/private|secret|Users/u);
  expect(
    (JSON.parse(text) as { recent_errors: Array<Record<string, unknown>> }).recent_errors.map(
      ({ at, ...rest }) => {
        expect(typeof at).toBe("string");
        return rest;
      },
    ),
  ).toEqual([
    { context: "login", status: 401 },
    {
      context: "upload",
      code: "skill_state_changed",
      diagnostic_id: "fdiag_" + "a".repeat(32),
    },
  ]);
});
it("keeps at most twenty memory-only entries and clears them on sign-out", () => {
  for (let i = 0; i < 30; i++) recordDiagnostic({ status: 503 });
  expect(
    (JSON.parse(diagnosticSummary({ language: "en" })) as { recent_errors: unknown[] })
      .recent_errors,
  ).toHaveLength(20);
  clearDiagnostics();
  expect(
    (JSON.parse(diagnosticSummary({ language: "en" })) as { recent_errors: unknown[] })
      .recent_errors,
  ).toEqual([]);
});
