import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { createMessageId } from "../../ids/index.js";
import { MessageRefsSchema } from "./messages.js";

describe("immutable reply context projection", () => {
  const reply = {
    status: "resolved",
    message_id: createMessageId(),
    role: "human",
    text: "A prior message",
    truncated: false,
    external_reference_sources: [`external_ref_${"a".repeat(32)}`],
  };
  it("keeps old refs valid and accepts bounded resolved/unavailable context", () => {
    for (const refs of [
      {},
      { reply_context: reply },
      {
        reply_context: {
          status: "unavailable",
          reason_code: "parent_not_observed_in_binding",
        },
      },
    ])
      expect(Value.Check(MessageRefsSchema, refs)).toBe(true);
  });
  it("rejects oversized quotes, duplicate hints and private locators", () => {
    for (const patch of [
      { text: "x".repeat(2001) },
      { role: "owner" },
      { resource_ref: "private_key" },
      { external_reference_sources: Array(17).fill(reply.external_reference_sources[0]) },
      {
        external_reference_sources: [
          ...reply.external_reference_sources,
          ...reply.external_reference_sources,
        ],
      },
    ])
      expect(Value.Check(MessageRefsSchema, { reply_context: { ...reply, ...patch } })).toBe(false);
  });
});
