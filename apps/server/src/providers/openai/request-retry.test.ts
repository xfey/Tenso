import { afterEach, describe, expect, it, vi } from "vitest";
import { APIConnectionError } from "openai";
import { transientRequestDelayMs, waitForRequestRetry } from "./request-retry.js";
import { isRecoverableGatewayRejection } from "./gateway-request-rejection.js";

const MAAS_ERROR = {
  code: "400001",
  type: "invalid_request_error",
  param: "",
  message:
    "The request is invalid: the request was rejected by an internal MaaS component. Please check the request body, required fields, and request format.",
};
const READ_BODY_ERROR = {
  ...MAAS_ERROR,
  message:
    "The request is invalid: read body failed. Please check the request body, required fields, and request format.",
};

describe("provider request backoff", () => {
  it.each([MAAS_ERROR, READ_BODY_ERROR])(
    "gives exact gateway rejections the existing bounded backoff policy: %j",
    (error) => {
      vi.spyOn(Math, "random").mockReturnValue(0);
      expect(
        Array.from({ length: 5 }, (_, i) => transientRequestDelayMs({ status: 400, error }, 0, i)),
      ).toEqual([500, 1000, 2000, 4000, 8000]);
      expect(transientRequestDelayMs({ status: 403, error })).toBeUndefined();
      expect(transientRequestDelayMs({ status: 400, error, name: "AbortError" })).toBeUndefined();
    },
  );

  it.each([
    { ...MAAS_ERROR, code: "400002" },
    { ...MAAS_ERROR, message: "Missing required field: input" },
    { ...MAAS_ERROR, type: "invalid_api_key" },
    { ...MAAS_ERROR, param: "model" },
    { ...READ_BODY_ERROR, code: "400002" },
    { ...READ_BODY_ERROR, type: "server_error" },
    { ...READ_BODY_ERROR, param: "input" },
    { ...READ_BODY_ERROR, message: "read body failed" },
    { ...READ_BODY_ERROR, message: `${READ_BODY_ERROR.message} Missing input` },
    { message: READ_BODY_ERROR.message },
    null,
    "400001",
    [MAAS_ERROR],
  ])("does not retry unrelated or incomplete rejection envelopes: %j", (error) => {
    expect(isRecoverableGatewayRejection(error)).toBe(false);
    expect(transientRequestDelayMs({ status: 400, error })).toBeUndefined();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("backs off exponentially with jitter instead of hammering an unavailable gateway", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(
      Array.from({ length: 5 }, (_, i) =>
        transientRequestDelayMs(new APIConnectionError({}), 0, i),
      ),
    ).toEqual([625, 1125, 2125, 4125, 8125]);
    expect(
      Array.from({ length: 5 }, (_, i) => transientRequestDelayMs({ status: 429 }, 0, i)),
    ).toEqual([1125, 2125, 4125, 8125, 16125]);
  });

  it("honors Retry-After seconds and dates without shortening backoff", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const now = Date.parse("2026-10-15T08:00:00Z");
    for (const value of ["60", "Thu, 15 Oct 2026 08:01:00 GMT"])
      expect(
        transientRequestDelayMs(
          { status: 503, headers: new Headers({ "retry-after": value }) },
          now,
        ),
      ).toBe(60_000);
    expect(
      transientRequestDelayMs(
        { status: 503, headers: new Headers({ "retry-after": "0" }) },
        now,
        4,
      ),
    ).toBe(8_000);
  });

  it.each([
    { status: 400, code: "400001" },
    { status: 401 },
    { status: 403 },
    { status: 404 },
    { status: 429, code: "insufficient_quota" },
    { status: 429, code: "billing_not_active" },
    { status: 503, code: "model_not_available" },
    { name: "AbortError", status: 503 },
    new Error("unclassified"),
  ])("does not reinterpret permanent or unknown failures as transport: %j", (error) => {
    expect(transientRequestDelayMs(error)).toBeUndefined();
  });

  it("does not start a retry when its wait consumes the remaining deadline", async () => {
    vi.useFakeTimers();
    expect(await waitForRequestRetry(1000, Date.now() + 1000)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    const retry = waitForRequestRetry(500, Date.now() + 2000);
    await vi.advanceTimersByTimeAsync(500);
    expect(await retry).toBe(true);
  });
});
