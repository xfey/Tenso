import { describe, expect, it } from "vitest";

import { joinRouteFromInviteLink, parseJoinInvitation } from "./project-center-join.js";

describe("Project Center join link parsing", () => {
  it("accepts full invite URLs, join paths, and raw tokens", () => {
    expect(joinRouteFromInviteLink("https://tenso.work/join/visible-token")).toBe(
      "/join/visible-token",
    );
    expect(joinRouteFromInviteLink(" /join/visible-token ")).toBe("/join/visible-token");
    expect(joinRouteFromInviteLink("join/visible-token?utm=test")).toBe("/join/visible-token");
    expect(joinRouteFromInviteLink("visible-token")).toBe("/join/visible-token");
  });

  it("extracts a Tenso join link from the full invitation message", () => {
    const invitation = `A teammate invited you to join the Tenso project “shadcn-admin”.

Open the invitation link:
https://tenso.work/join/8a7QxV1hz_bMkkejeQfmFKyD`;

    expect(joinRouteFromInviteLink(invitation)).toBe("/join/8a7QxV1hz_bMkkejeQfmFKyD");
    expect(joinRouteFromInviteLink(`Open (https://tenso.work/join/visible-token).`)).toBe(
      "/join/visible-token",
    );
  });

  it("deduplicates repeated links and rejects multiple distinct invitations", () => {
    expect(
      parseJoinInvitation(
        "https://tenso.work/join/visible-token\nhttps://tenso.work/join/visible-token",
      ),
    ).toEqual({ kind: "matched", route: "/join/visible-token" });
    expect(
      parseJoinInvitation(
        "https://tenso.work/join/visible-token\nhttps://tenso.work/join/another-token",
      ),
    ).toEqual({ kind: "ambiguous" });
  });

  it("rejects empty values, malformed tokens, and Relay API paths", () => {
    expect(joinRouteFromInviteLink("")).toBeNull();
    expect(joinRouteFromInviteLink("bad token")).toBeNull();
    expect(
      joinRouteFromInviteLink("https://tenso.work/api/v1/join/visible-token/accept"),
    ).toBeNull();
  });
});
