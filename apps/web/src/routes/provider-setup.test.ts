import { describe, expect, it } from "vitest";

import { createRelayProjectRef } from "@tutti/shared/ids";

import {
  providerSetupOpenTarget,
  setupJoinUrl,
  type HostLocalLaunchStatus,
} from "./provider-setup-open.js";

function launchStatus(
  patch: Partial<NonNullable<HostLocalLaunchStatus["relay"]>>,
): HostLocalLaunchStatus {
  return {
    relay: {
      relay_project_ref: createRelayProjectRef(),
      join_url_visibility: "visible_once",
      ...patch,
    },
  };
}

describe("provider setup route helpers", () => {
  it("uses only visible launch join URLs as setup fallback targets", () => {
    expect(
      setupJoinUrl(
        launchStatus({
          join_url: "http://127.0.0.1:4370/join/visible-token",
        }),
      ),
    ).toBe("http://127.0.0.1:4370/join/visible-token");
    expect(
      setupJoinUrl(
        launchStatus({
          join_url: "http://127.0.0.1:4370/join/hidden-token",
          join_url_visibility: "not_recoverable",
        }),
      ),
    ).toBeUndefined();
    expect(setupJoinUrl(launchStatus({}))).toBeUndefined();
  });

  it("hands host-local setup pages to the visible join URL before opening Relay directly", () => {
    const status = launchStatus({
      join_url: "https://tenso.work/join/visible-token",
    });

    expect(
      providerSetupOpenTarget(status, {
        currentOrigin: "http://127.0.0.1:4371",
        relayBaseUrl: "https://tenso.work",
      }),
    ).toEqual({
      kind: "join",
      joinUrl: "https://tenso.work/join/visible-token",
    });
  });

  it("opens Relay directly only when no visible join URL exists and setup is on Relay origin", () => {
    const relayProjectRef = createRelayProjectRef();
    const status = launchStatus({
      relay_project_ref: relayProjectRef,
      join_url_visibility: "not_recoverable",
    });

    expect(
      providerSetupOpenTarget(status, {
        currentOrigin: "https://tenso.work",
        relayBaseUrl: "https://tenso.work",
      }),
    ).toEqual({
      kind: "relay_open",
      relayProjectRef,
    });
    expect(
      providerSetupOpenTarget(status, {
        currentOrigin: "http://127.0.0.1:4371",
        relayBaseUrl: "https://tenso.work",
      }),
    ).toEqual({
      kind: "unavailable",
      message: "Open the latest Join URL printed by tenso launch.",
    });
  });

  it("reports unavailable relay launch status", () => {
    expect(
      providerSetupOpenTarget(undefined, {
        currentOrigin: "http://127.0.0.1:4371",
        relayBaseUrl: "https://tenso.work",
      }),
    ).toEqual({
      kind: "unavailable",
      message: "Relay project is unavailable",
    });
  });
});
