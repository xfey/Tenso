import { describe, expect, it } from "vitest";

import { formatJoinLinkValidity } from "./terminal-qr.js";

describe("join link terminal metadata", () => {
  it("renders exact expiration and approximate remaining minutes", () => {
    expect(
      formatJoinLinkValidity({
        expiresAt: "2026-07-06T10:30:00.000Z",
        now: new Date("2026-07-06T10:00:01.000Z"),
      }),
    ).toBe("Join link valid until: 2026-07-06T10:30:00.000Z (about 30 min)");
  });

  it("falls back when Relay does not report expiration", () => {
    expect(formatJoinLinkValidity({ reusable: true })).toBe(
      "Join link validity: reusable; expiration was not reported.",
    );
  });
});
