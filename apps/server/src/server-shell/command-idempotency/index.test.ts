import { describe, expect, it } from "vitest";

import { createCommandRequestHash, decideCommandIdempotencyReplay } from "./index.js";

describe("host command idempotency skeleton", () => {
  it("hashes command request payloads with stable canonical JSON", () => {
    expect(
      createCommandRequestHash({
        command_name: "messages.create",
        payload: { b: 2, a: 1 },
      }),
    ).toBe(
      createCommandRequestHash({
        command_name: "messages.create",
        payload: { a: 1, b: 2 },
      }),
    );
  });

  it("detects replay mismatch without storing raw payload", () => {
    const request = {
      command_name: "messages.create",
      target_ref: "main_chat",
      payload: { body: "hello" },
    };
    const requestHash = createCommandRequestHash(request);

    expect(
      decideCommandIdempotencyReplay(
        {
          command_id: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          command_name: "messages.create",
          target_ref: "main_chat",
          request_hash: requestHash,
          status: "completed",
          disposition: { kind: "created" },
        },
        request,
      ),
    ).toEqual({
      kind: "replay",
      status: "completed",
      disposition: { kind: "created" },
    });

    expect(
      decideCommandIdempotencyReplay(
        {
          command_id: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          command_name: "messages.create",
          target_ref: "main_chat",
          request_hash: requestHash,
          status: "completed",
        },
        {
          ...request,
          payload: { body: "different" },
        },
      ),
    ).toEqual({ kind: "mismatch", error_code: "command_replay_mismatch" });
  });
});
