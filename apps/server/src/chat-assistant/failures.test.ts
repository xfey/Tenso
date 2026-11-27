import { describe, expect, it } from "vitest";
import { chatFailure, chatFailureMessage, classifyChatFailure } from "./failures.js";

describe("localized safe Chat notices", () => {
  it("keeps failure identity and recovery independent of presentation", () => {
    const failure = chatFailure("provider_timeout", "test_diagnostic");
    expect(chatFailureMessage(failure, "zh-CN")).toBe(
      "这次回答超时了，你可以重新发送问题。 诊断编号: test_diagnostic",
    );
    expect(chatFailureMessage(failure, "zh-TW")).toContain("這次回答逾時了");
    expect(chatFailureMessage(failure, "ja")).toBe(chatFailureMessage(failure));
    expect(failure).toEqual({
      code: "provider_timeout",
      category: "dependency",
      recovery: "resend_request",
      diagnostic_id: "test_diagnostic",
    });
  });
  it("does not translate or leak arbitrary errors or grant automatic retries", () => {
    const failure = classifyChatFailure(new Error("private credential text"), "safe_id");
    for (const locale of ["en", "zh-Hans", "zh-Hant"]) {
      expect(chatFailureMessage(failure, locale)).not.toContain("private credential");
      expect(chatFailureMessage(failure, locale)).toContain("safe_id");
      expect(
        chatFailureMessage(chatFailure("reference_authorization_required", "safe_id"), locale),
      ).not.toContain("undefined");
    }
    expect(failure.recovery).toBe("contact_support");
  });
});
