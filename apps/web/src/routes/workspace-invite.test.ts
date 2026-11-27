import { describe, expect, it } from "vitest";

import { buildWorkspaceInviteText } from "./workspace-invite.js";

describe("buildWorkspaceInviteText", () => {
  it("adds the inviter and project context before the join URL", () => {
    expect(
      buildWorkspaceInviteText({
        inviterName: "Ada",
        projectName: "Launch Room",
        joinUrl: "https://tenso.work/join/invite_123",
      }),
    ).toBe(
      "Ada invited you to join the Tenso project “Launch Room”.\n\n" +
        "Open the invitation link:\n" +
        "https://tenso.work/join/invite_123",
    );
  });

  it("keeps shared text on one line when display labels contain extra whitespace", () => {
    expect(
      buildWorkspaceInviteText({
        inviterName: "  Ada\nLovelace ",
        projectName: " Launch\tRoom ",
        joinUrl: " https://tenso.work/join/invite_123 ",
      }),
    ).toBe(
      "Ada Lovelace invited you to join the Tenso project “Launch Room”.\n\n" +
        "Open the invitation link:\n" +
        "https://tenso.work/join/invite_123",
    );
  });
});
