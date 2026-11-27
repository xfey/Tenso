import { readTurnError } from "./openai/app-server/runtime-helpers.js";
import { describe, expect, it } from "vitest";
import { providerFailureCode, providerFailureMetadata } from "./failure-classification.js";
import { safeRuntimeFailureSummary } from "../runtime-failures.js";
import { chatFailureMessage, classifyChatFailure } from "../chat-assistant/failures.js";

describe("bounded provider failure facts", () => {
  it.each([
    [{ code: "managed_balance_exhausted" }, "provider_quota_or_billing_required"],
    [{ code: "managed_trial_not_enabled" }, "provider_auth_invalid"],
    [{ code: "credit_pricing_drift" }, "provider_service_unavailable"],
    [
      {
        code: "turn_failed",
        details: { turn_error_code: "insufficient_quota", turn_error_http_status: 429 },
      },
      "provider_quota_or_billing_required",
    ],
    [{ code: "turn_failed", details: { turn_error_http_status: 429 } }, "provider_rate_limited"],
    [{ code: "turn_failed", details: { turn_error_http_status: 401 } }, "provider_auth_invalid"],
    [
      { code: "turn_failed", details: { turn_error_http_status: 413 } },
      "provider_request_too_large",
    ],
    [
      { code: "turn_failed", details: { turn_error_code: "invalid_request_error" } },
      "provider_request_rejected",
    ],
    [
      {
        code: "turn_failed",
        details: { turn_error_code: "httpConnectionFailed", turn_error_http_status: 400 },
      },
      "provider_request_rejected",
    ],
    [
      {
        code: "turn_failed",
        details: { turn_error_code: "insufficient_quota", turn_error_http_status: 400 },
      },
      "provider_quota_or_billing_required",
    ],
    [
      { code: "turn_failed", details: { turn_error_code: "model_not_found" } },
      "provider_model_unavailable",
    ],
    [{ code: "output_parse_failed" }, "provider_output_invalid"],
    [{ reason: "provider_invalid_response" }, "provider_output_invalid"],
    [{ reason: "provider_response_refused" }, "provider_response_refused"],
    [
      { code: "turn_failed", details: { turn_error_code: "usageLimitExceeded" } },
      "provider_quota_or_billing_required",
    ],
    // HTTP 404 alone cannot prove whether the model or endpoint is missing.
    [
      { code: "turn_failed", details: { turn_error_http_status: 404 } },
      "provider_service_unavailable",
    ],
  ])("classifies only stable fields (%j)", (error, expected) => {
    expect(providerFailureCode(error)).toBe(expected);
    expect(classifyChatFailure(error, "test_diagnostic").code).toBe(expected);
  });
  it("leaves prose, generic 403 and ambiguous turn failures unknown", () => {
    for (const error of [
      new Error("invalid API key sk-private"),
      { code: "turn_failed" },
      { code: "turn_failed", details: { turn_error_http_status: 403, stderr_excerpt: "secret" } },
    ]) {
      expect(providerFailureCode(error)).toBeUndefined();
      expect(classifyChatFailure(error, "test_diagnostic")).toMatchObject({
        code: "internal_error",
        recovery: "contact_support",
      });
      expect(safeRuntimeFailureSummary("Run", error, "run_failed")).not.toMatch(
        /secret|sk-private|Retry/,
      );
    }
  });
});

it("classifies the observed JSON-string gateway rejection without inventing an HTTP status", () => {
  const message = JSON.stringify({
    error: {
      type: "invalid_request_error",
      code: "400001",
      param: "",
      message: "private upstream detail",
    },
  });
  const details = readTurnError({ turn: { error: { message, codexErrorInfo: "other" } } });
  expect(details).toEqual({ message, code: "invalid_request_error" });
  const error = { code: "turn_failed", details: { turn_error_code: details.code } };
  const failure = classifyChatFailure(error, "fixture_diagnostic");
  expect(failure).toMatchObject({
    code: "provider_request_rejected",
    category: "dependency",
    recovery: "contact_support",
  });
  expect(chatFailureMessage(failure, "zh-Hans")).toContain("模型服务拒绝");
  expect(chatFailureMessage(failure, "en")).toContain("model service rejected");
  expect(safeRuntimeFailureSummary("Run", error, "run_failed")).toContain(
    "provider_request_rejected",
  );
  expect(
    chatFailureMessage(failure) + safeRuntimeFailureSummary("Run", error, "run_failed"),
  ).not.toContain("private upstream detail");
});

it("explains the observed 413 using protocol status without exposing the HTML body", () => {
  const details = readTurnError({
    turn: {
      error: {
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 413 } },
        message: "unexpected status 413 Payload Too Large: <html>private upstream detail</html>",
      },
    },
  });
  const error = {
    code: "turn_failed",
    details: { turn_error_code: details.code, turn_error_http_status: details.httpStatus },
  };
  const failure = classifyChatFailure(error, "fixture_diagnostic");
  expect(failure).toMatchObject({
    code: "provider_request_too_large",
    category: "capacity",
    recovery: "contact_support",
  });
  expect(providerFailureMetadata(failure.code)).toEqual({
    category: "capacity",
    recovery: "contact_support",
  });
  expect(chatFailureMessage(failure, "en")).toContain("size limit");
  expect(chatFailureMessage(failure, "zh-Hans")).toContain("超过");
  expect(chatFailureMessage(failure, "zh-Hant")).toContain("超過");
  expect(safeRuntimeFailureSummary("Run", error, "run_failed")).toContain("size limit");
  expect(
    chatFailureMessage(failure) + safeRuntimeFailureSummary("Run", error, "run_failed"),
  ).not.toMatch(/private upstream detail|<html>/);
  expect(
    providerFailureCode({ code: "turn_failed", message: "413 Payload Too Large" }),
  ).toBeUndefined();
});

it("reads only bounded structured provider errors and preserves explicit Codex facts", () => {
  const message = JSON.stringify({ error: { code: "400001", type: "invalid_request_error" } });
  for (const invalid of [
    "invalid_request_error",
    `model said: ${message}`,
    message.slice(0, -1),
    JSON.stringify([{ error: { type: "invalid_request_error" } }]),
    JSON.stringify({ error: "invalid_request_error" }),
    JSON.stringify({ error: { code: "sk-private", type: "unrecognized" } }),
    JSON.stringify({ error: { type: "invalid_request_error", message: "x".repeat(8192) } }),
  ]) {
    expect(
      readTurnError({ turn: { error: { message: invalid, codexErrorInfo: "other" } } }).code,
    ).toBeUndefined();
  }
  expect(
    readTurnError({ turn: { error: { message, codexErrorInfo: "usageLimitExceeded" } } }).code,
  ).toBe("usageLimitExceeded");
  expect(readTurnError({ turn: { error: { message, code: "invalid_api_key" } } }).code).toBe(
    "invalid_api_key",
  );
  expect(
    readTurnError({
      turn: {
        error: { message, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } },
      },
    }),
  ).toMatchObject({ code: "httpConnectionFailed", httpStatus: 401 });
  expect(readTurnError({ turn: { items: [{ text: message }] } })).toEqual({});
  expect(
    readTurnError({
      turn: {
        error: {
          message: JSON.stringify({
            error: { code: "insufficient_quota", type: "invalid_request_error" },
          }),
          codexErrorInfo: "other",
        },
      },
    }).code,
  ).toBe("insufficient_quota");
});

it("preserves the observed string quota variant without interpreting arbitrary prose", () => {
  expect(readTurnError({ turn: { error: { codexErrorInfo: "usageLimitExceeded" } } })).toEqual({
    code: "usageLimitExceeded",
  });
  expect(readTurnError({ turn: { error: { codexErrorInfo: "other" } } })).toEqual({});
});

it("recognizes only the known gateway pre-charge refusal, without exposing its body", () => {
  const details = readTurnError({
    turn: {
      error: {
        message:
          "unexpected status 403 Forbidden: 预扣费额度失败, 用户剩余额度: ＄0.006400, 需要预扣费额度: ＄0.019468 (request id: fixture), url: https://models.example/responses",
      },
    },
  });
  expect(details).toMatchObject({ code: "insufficient_quota", httpStatus: 403 });
  expect(
    providerFailureCode({
      code: "turn_failed",
      details: { turn_error_code: details.code, turn_error_http_status: details.httpStatus },
    }),
  ).toBe("provider_quota_or_billing_required");
  expect(
    readTurnError({ turn: { error: { message: "403 Forbidden: unavailable" } } }).code,
  ).toBeUndefined();
  expect(
    readTurnError({
      turn: {
        items: [
          {
            text: "403 Forbidden: 预扣费额度失败, 用户剩余额度: ＄0.006400, 需要预扣费额度: ＄0.019468",
          },
        ],
      },
    }),
  ).toEqual({});
});
