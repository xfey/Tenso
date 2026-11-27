import { describe, expect, it } from "vitest";

import {
  canonicalJsonStringify,
  createCommandRequestCanonicalInput,
  createInterruptedCommandDisposition,
  decideCommandReplay,
  redactCommandDisposition,
} from "./index.js";

describe("command idempotency shared helpers", () => {
  it("canonicalizes JSON with stable object key order", () => {
    expect(canonicalJsonStringify({ b: 2, a: { d: true, c: null } })).toBe(
      '{"a":{"c":null,"d":true},"b":2}',
    );
  });

  it("rejects non-JSON values", () => {
    expect(() => canonicalJsonStringify({ value: undefined })).toThrow(
      "Cannot canonicalize non-JSON value",
    );
    expect(() => canonicalJsonStringify(Number.NaN)).toThrow(
      "Cannot canonicalize non-finite number",
    );
  });

  it("builds canonical command request input without command id or issued_at", () => {
    expect(
      createCommandRequestCanonicalInput({
        command_name: "send_message",
        payload: { body: "hello" },
      }),
    ).toBe('{"command_name":"send_message","payload":{"body":"hello"},"target_ref":null}');
  });

  it("decides replay, mismatch, and in-progress behavior", () => {
    expect(decideCommandReplay(undefined, "hash")).toEqual({ kind: "start" });
    expect(
      decideCommandReplay(
        {
          command_id: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          command_name: "send_message",
          request_hash: "other",
          status: "completed",
        },
        "hash",
      ),
    ).toEqual({ kind: "mismatch", error_code: "command_replay_mismatch" });
    expect(
      decideCommandReplay(
        {
          command_id: "idem_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          command_name: "send_message",
          request_hash: "hash",
          status: "in_progress",
        },
        "hash",
      ),
    ).toEqual({
      kind: "in_progress",
      disposition: createInterruptedCommandDisposition(),
    });
  });

  it("redacts stored dispositions", () => {
    expect(
      redactCommandDisposition({
        kind: "accepted",
        host_connection_token: "example-host-token",
      }),
    ).toEqual({
      kind: "accepted",
      host_connection_token: "[REDACTED:host_secret]",
    });
  });
});
