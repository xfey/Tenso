import { describe, expect, it } from "vitest";

import {
  createRelayAccountRef,
  createRelayClientSessionId,
  createRelayPlatformSessionRef,
  createRelayProjectRef,
} from "@tutti/shared/ids";

import {
  FEISHU_PLATFORM_SESSION_CONTEXT_METADATA_KEY,
  RELAY_SESSION_CONTEXT_METADATA_KEY,
  RelaySessionInvalidError,
  readFeishuPlatformSessionContext,
  readRelaySessionContext,
  requireFeishuPlatformSessionContext,
  requireRelaySessionContext,
} from "./relay-session-context.js";

describe("Relay session context parsing", () => {
  it("reads context only from trusted tunnel metadata key", () => {
    const context = {
      account_ref: createRelayAccountRef(),
      display_name: "Ada",
      avatar: { kind: "initials", initials: "AD", color: "green" },
      membership: {
        label: "member" as const,
        relay_project_ref: createRelayProjectRef(),
        joined_at: "2026-05-12T11:30:00.000Z",
      },
      client_session_id: createRelayClientSessionId(),
      client_session_created_at: "2026-05-13T00:00:00.000Z",
    };

    expect(
      readRelaySessionContext({
        [RELAY_SESSION_CONTEXT_METADATA_KEY]: context,
        account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      }),
    ).toEqual({ kind: "present", context });
  });

  it("rejects missing or malformed context", () => {
    expect(readRelaySessionContext({})).toEqual({ kind: "missing" });
    expect(
      readRelaySessionContext({
        [RELAY_SESSION_CONTEXT_METADATA_KEY]: {
          account_ref: createRelayAccountRef(),
          display_name: "Ada",
        },
      }),
    ).toEqual({ kind: "invalid" });
    expect(() => requireRelaySessionContext({})).toThrow(RelaySessionInvalidError);
  });

  it("reads the dedicated Feishu platform session context only from trusted metadata", () => {
    const context = {
      platform_session_ref: createRelayPlatformSessionRef(),
      account_ref: createRelayAccountRef(),
      display_name: "Ada",
      avatar: { kind: "initials", initials: "AD", color: "green" },
      membership: {
        label: "member" as const,
        relay_project_ref: createRelayProjectRef(),
        joined_at: "2026-08-26T12:00:00.000Z",
      },
      binding_ref: "binding_fixture",
      installation_ref: "installation_fixture",
      external_subject_ref: "open_id:member_fixture",
      platform_session_created_at: "2026-08-26T12:00:01.000Z",
      platform_session_expires_at: "2026-08-27T00:00:01.000Z",
    } as const;

    expect(
      readFeishuPlatformSessionContext({
        [FEISHU_PLATFORM_SESSION_CONTEXT_METADATA_KEY]: context,
      }),
    ).toEqual({ kind: "present", context });
    expect(() => requireFeishuPlatformSessionContext({})).toThrow(RelaySessionInvalidError);
  });
});
