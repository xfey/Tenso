import { describe, expect, it } from "vitest";

import {
  FEISHU_DIAGNOSTIC_ID_HEADER,
  FEISHU_WEB_RELEASE_HEADER,
  isFeishuDiagnosticId,
  isFeishuRequestDiagnostics,
  isFeishuWebRelease,
} from "./index.js";

describe("Feishu request diagnostics", () => {
  it("accepts only bounded opaque correlation values", () => {
    expect(FEISHU_DIAGNOSTIC_ID_HEADER).toBe("x-tutti-feishu-diagnostic-id");
    expect(FEISHU_WEB_RELEASE_HEADER).toBe("x-tutti-feishu-web-release");
    expect(isFeishuDiagnosticId(`fdiag_${"a".repeat(32)}`)).toBe(true);
    expect(isFeishuWebRelease("e3-diagnostics-1")).toBe(true);
    expect(
      isFeishuRequestDiagnostics({
        diagnosticId: `fdiag_${"b".repeat(32)}`,
        webRelease: "e3-diagnostics-1",
      }),
    ).toBe(true);
  });

  it("rejects unbounded, structured, or secret-shaped values", () => {
    expect(isFeishuDiagnosticId("project=prj_secret")).toBe(false);
    expect(isFeishuDiagnosticId(`fdiag_${"a".repeat(65)}`)).toBe(false);
    expect(isFeishuWebRelease("release with spaces")).toBe(false);
    expect(isFeishuWebRelease(`r${"x".repeat(64)}`)).toBe(false);
    expect(
      isFeishuRequestDiagnostics({
        diagnosticId: `fdiag_${"a".repeat(32)}`,
        webRelease: "token=secret",
      }),
    ).toBe(false);
  });
});
