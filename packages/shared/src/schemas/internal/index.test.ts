import { describe, expect, it } from "vitest";

import {
  createRelayAccountRef,
  createRelayClientSessionId,
  createRelayPlatformSessionRef,
  createRelayProjectRef,
} from "../../ids/index.js";
import {
  isFeishuPlatformSessionContext,
  isRelaySessionContext,
  parseFeishuPlatformSessionContext,
  parseRelaySessionContext,
} from "./index.js";

describe("internal schemas", () => {
  it("validates Relay session context without email or browser identity fields", () => {
    const context = {
      account_ref: createRelayAccountRef(),
      display_name: "Ada",
      avatar: { kind: "initials", initials: "AD", color: "green" },
      membership: {
        label: "owner",
        relay_project_ref: createRelayProjectRef(),
        joined_at: "2026-05-12T11:30:00.000Z",
      },
      client_session_id: createRelayClientSessionId(),
      client_session_created_at: "2026-05-12T12:00:00.000Z",
    };

    expect(isRelaySessionContext(context)).toBe(true);
    expect(parseRelaySessionContext(context)).toEqual(context);
  });

  it("rejects malformed Relay session context", () => {
    expect(
      isRelaySessionContext({
        account_ref: createRelayAccountRef(),
        display_name: "Ada",
        avatar: { kind: "initials", initials: "AD", color: "green" },
        membership: {
          label: "admin",
          relay_project_ref: createRelayProjectRef(),
          joined_at: "2026-05-12T11:30:00.000Z",
        },
        client_session_id: createRelayClientSessionId(),
        client_session_created_at: "2026-05-12T12:00:00.000Z",
      }),
    ).toBe(false);
  });

  it("validates a strict Feishu platform session context", () => {
    const context = {
      platform_session_ref: createRelayPlatformSessionRef(),
      account_ref: createRelayAccountRef(),
      display_name: "Ada",
      avatar: { kind: "initials", initials: "AD", color: "green" },
      membership: {
        label: "member",
        relay_project_ref: createRelayProjectRef(),
        joined_at: "2026-08-26T12:00:00.000Z",
      },
      binding_ref: "binding_fixture",
      installation_ref: "installation_fixture",
      external_subject_ref: "open_id:member_fixture",
      platform_session_created_at: "2026-08-26T12:00:01.000Z",
      platform_session_expires_at: "2026-08-27T00:00:01.000Z",
    } as const;

    expect(isFeishuPlatformSessionContext(context)).toBe(true);
    expect(parseFeishuPlatformSessionContext(context)).toEqual(context);
    expect(isFeishuPlatformSessionContext({ ...context, unexpected_authority: true })).toBe(false);
  });
});
