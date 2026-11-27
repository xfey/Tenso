import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { createMessageId } from "../../ids/index.js";
import { ChatRequestStatusSchema } from "./operation-status.js";

const base = {
  operation: { kind: "chat_answer", ref: createMessageId() },
  revision: 1,
  created_at: "2026-09-17T00:00:00.000Z",
  updated_at: "2026-09-17T00:00:00.000Z",
};

describe("operation status contract", () => {
  it("requires durable evidence for success and typed failure for failure", () => {
    expect(
      Value.Check(ChatRequestStatusSchema, { ...base, status: "queued", phase: "queue" }),
    ).toBe(true);
    expect(
      Value.Check(ChatRequestStatusSchema, { ...base, status: "succeeded", phase: "settled" }),
    ).toBe(false);
    expect(
      Value.Check(ChatRequestStatusSchema, {
        ...base,
        status: "succeeded",
        phase: "settled",
        response_message_id: createMessageId(),
      }),
    ).toBe(true);
    expect(
      Value.Check(ChatRequestStatusSchema, { ...base, status: "failed", phase: "settled" }),
    ).toBe(false);
  });
  it("rejects transport uncertainty, secret metadata and invented recovery actions", () => {
    expect(
      Value.Check(ChatRequestStatusSchema, { ...base, status: "unknown", phase: "queue" }),
    ).toBe(false);
    expect(
      Value.Check(ChatRequestStatusSchema, {
        ...base,
        status: "queued",
        phase: "queue",
        token: "secret",
      }),
    ).toBe(false);
    const failure = {
      code: "provider_auth_invalid",
      category: "access",
      recovery: "check_provider",
      diagnostic_id: "evt_safe",
    };
    expect(
      Value.Check(ChatRequestStatusSchema, {
        ...base,
        status: "failed",
        phase: "settled",
        failure,
      }),
    ).toBe(true);
    expect(
      Value.Check(ChatRequestStatusSchema, {
        ...base,
        status: "failed",
        phase: "settled",
        failure: { ...failure, recovery: "rerun_everything" },
      }),
    ).toBe(false);
  });
});
