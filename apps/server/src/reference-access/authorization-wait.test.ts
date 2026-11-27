import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReferenceInvocation } from "./service.js";
import { ExternalReferenceTransportError } from "@tutti/relay-client";
import {
  ReferenceAuthorizationRequiredError,
  ReferenceAuthorizationWait,
} from "./authorization-wait.js";

function fixture() {
  vi.useFakeTimers();
  const invocation = {
    reference_invocation_ref: "fixture",
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  };
  const authorization = {
    authorization_ref: `ref_auth_${"a".repeat(32)}`,
    profile: "docx" as const,
    status: "pending" as "pending" | "authorized" | "expired",
    expires_at: invocation.expires_at,
  };
  const required = () =>
    new ReferenceAuthorizationRequiredError({
      kind: "authorization_required",
      authorization: { ...authorization },
    });
  const operation = vi.fn(() =>
    authorization.status === "authorized"
      ? Promise.resolve("fresh document")
      : Promise.reject(required()),
  );
  const status = vi.fn(() => Promise.resolve({ ...authorization }));
  return {
    invocation,
    authorization,
    required,
    operation,
    status,
    wait: new ReferenceAuthorizationWait(status),
  };
}
afterEach(() => vi.useRealTimers());

describe("authorization waits on the original read", () => {
  it("holds the result, shares one status check and continues reads only after authorization", async () => {
    const f = fixture();
    let answered = false;
    const first = f.wait.run(f.invocation, f.operation).then((value) => {
      answered = true;
      return value;
    });
    const second = f.wait.run(f.invocation, f.operation);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(answered).toBe(false);
    expect(f.operation).toHaveBeenCalledTimes(2);
    expect(f.status).toHaveBeenCalledTimes(4);
    f.authorization.status = "authorized";
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await first).toBe("fresh document");
    expect(await second).toBe("fresh document");
    expect(f.operation).toHaveBeenCalledTimes(4);
  });

  it("ends after five minutes without replaying the operation or granting a new wait budget", async () => {
    const f = fixture();
    const result = f.wait.run(f.invocation, f.operation).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await result).toMatchObject({
      code: "reference_authorization_required",
      waitTimedOut: true,
    });
    expect(f.operation).toHaveBeenCalledTimes(1);
    expect(f.status.mock.calls.length).toBeLessThan(25);
    await expect(f.wait.run(f.invocation, f.operation)).rejects.toMatchObject({
      waitTimedOut: true,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels disconnected readers and respects invocation expiry", async () => {
    const f = fixture(),
      controller = new AbortController();
    const result = f.wait
      .run({ ...f.invocation, signal: controller.signal }, f.operation)
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    expect(await result).toMatchObject({ code: "reference_request_cancelled" });
    const calls = f.status.mock.calls.length;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(f.status).toHaveBeenCalledTimes(calls);
    const second = new ReferenceAuthorizationWait(f.status)
      .run({ ...f.invocation, expires_at: new Date(Date.now() + 1_000).toISOString() }, f.operation)
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await second).toMatchObject({ code: "reference_invocation_expired" });
  });

  it("bounds an in-flight check and never returns late authorization after timeout", async () => {
    const f = fixture();
    const status = vi.fn(
      (_ref: string, invocation: ReferenceInvocation) =>
        new Promise<never>((_resolve, reject) =>
          invocation.signal!.addEventListener(
            "abort",
            () => reject(new ExternalReferenceTransportError("reference_transport_unavailable")),
            { once: true },
          ),
        ),
    );
    const result = new ReferenceAuthorizationWait(status)
      .run(f.invocation, f.operation)
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await result).toMatchObject({ waitTimedOut: true });
    expect(f.operation).toHaveBeenCalledTimes(1);
  });

  it("keeps delivery and resource failures distinct and only tolerates transient polling failures", async () => {
    const f = fixture();
    f.status.mockRejectedValueOnce(
      new ExternalReferenceTransportError("reference_transport_unavailable"),
    );
    const first = f.wait.run(f.invocation, f.operation).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000);
    f.status.mockRejectedValueOnce(
      new ExternalReferenceTransportError("reference_authorization_delivery_failed"),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toMatchObject({ reasonCode: "reference_authorization_delivery_failed" });
    const denied = vi
      .fn()
      .mockRejectedValue(new ExternalReferenceTransportError("feishu_docx_access_denied"));
    await expect(f.wait.run(f.invocation, denied)).rejects.toMatchObject({
      reasonCode: "feishu_docx_access_denied",
    });
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it("does not loop when an authorized status is stale or belongs to another request", async () => {
    const f = fixture();
    f.status.mockResolvedValue({ ...f.authorization, status: "authorized" });
    await expect(f.wait.run(f.invocation, f.operation)).rejects.toMatchObject({
      code: "reference_authorization_required",
      waitTimedOut: false,
    });
    expect(f.operation).toHaveBeenCalledTimes(2);
    f.status.mockResolvedValue({
      ...f.authorization,
      authorization_ref: `ref_auth_${"b".repeat(32)}`,
    });
    await expect(f.wait.run(f.invocation, f.operation)).rejects.toMatchObject({
      reasonCode: "reference_transport_invalid_response",
    });
  });
});
