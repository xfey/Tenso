import { describe, expect, it, vi } from "vitest";
import {
  createActivityRef,
  createMessageId,
  createRelayProjectRef,
  createWorkflowInvocationRef,
} from "@tutti/shared/ids";
import {
  createFeishuProjectClient,
  createHostProjectApiClientFromRelay,
  requestJson,
} from "./index.js";
import { parseChatRequestStatus, parseWorklistSubmission } from "./request-status.js";

const now = "2026-09-17T00:00:00.000Z";
describe("request status transport", () => {
  it("validates identity, state combinations and absence without treating it as failure", () => {
    const id = createMessageId();
    const value = {
      operation: { kind: "chat_answer", ref: id },
      revision: 1,
      status: "queued",
      phase: "queue",
      created_at: now,
      updated_at: now,
    };
    expect(parseChatRequestStatus(value, id)).toEqual(value);
    for (const invalid of [
      { ...value, status: "succeeded" },
      { ...value, private_path: "/secret" },
      { ...value, operation: { kind: "chat_answer", ref: createMessageId() } },
    ])
      expect(() => parseChatRequestStatus(invalid, id)).toThrow("could not be verified");
    expect(parseWorklistSubmission({ request: null })).toEqual({ request: null });
    const request = {
      operation: { kind: "worklist_submit", ref: createWorkflowInvocationRef() },
      activity_ref: createActivityRef(),
      created_at: now,
      status: "succeeded",
      phase: "settled",
    };
    expect(() => parseWorklistSubmission({ request }, createWorkflowInvocationRef())).toThrow();
  });

  it.each(["host", "feishu"] as const)(
    "uses exact read-only %s routes and never retries malformed status",
    async (kind) => {
      const fetch = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ request: { status: "succeeded" } })));
      const options = { relayBaseUrl: "https://example.test", fetch };
      const client =
        kind === "host"
          ? createHostProjectApiClientFromRelay({
              ...options,
              relayProjectRef: createRelayProjectRef(),
            })
          : createFeishuProjectClient(options, createRelayProjectRef());
      await expect(client.getWorklistSubmission()).rejects.toMatchObject({
        code: "response_parse_error",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]?.[0]).toContain("/worklist/submission");
      expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "GET" });
    },
  );

  it.each(["fetch", "body"] as const)(
    "separates %s abort from business failure without replaying POST",
    async (stage) => {
      const abort = new DOMException("private body", "AbortError");
      const fetch = vi
        .fn()
        .mockImplementation(() =>
          stage === "fetch"
            ? Promise.reject(abort)
            : Promise.resolve({ ok: true, status: 200, text: () => Promise.reject(abort) }),
        );
      await expect(
        requestJson({ baseUrl: "https://example.test", fetch }, "/worklist/submit", {
          method: "POST",
          body: {},
        }),
      ).rejects.toMatchObject({ code: "request_aborted", retryable: false });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("does not expose network exception text or replay a lost command", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("credential private-token at /private/path"));
    const error = await requestJson(
      { baseUrl: "https://example.test", fetch },
      "/worklist/submit",
      { method: "POST" },
    ).catch((value: unknown) => value);
    expect(error).toMatchObject({
      code: "network_error",
      message: "Network request failed; the operation outcome is not confirmed",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
