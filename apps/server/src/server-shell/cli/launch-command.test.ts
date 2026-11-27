import { describe, expect, it } from "vitest";

import { renderCompletionPage, renderFeishuCompletionPage } from "./launch-command.js";

describe("launch completion page", () => {
  it("keeps non-TTY output parseable and free of terminal control sequences", () => {
    const output = renderCompletionPage({
      joinUrl: "https://tenso.work/join/visible-token",
      joinTokenExpiresAt: "2026-07-06T10:30:00.000Z",
      projectId: "prj_123",
      workspaceRoot: "/tmp/acme-site",
      tty: false,
      hyperlinks: false,
    });

    expect(output).toContain("Tenso is hosting this project.");
    expect(output).toContain("Project: acme-site");
    expect(output).toContain("Join URL: https://tenso.work/join/visible-token");
    expect(output).toContain("Join link valid until: 2026-07-06T10:30:00.000Z");
    expect(output).not.toContain("about ");
    expect(output).not.toContain("QR code:");
    expect(output).not.toContain("Status: background host ready");
    expect(output).not.toContain("Branch:");
    expect(output).not.toContain("Relay:");
    expect(output).not.toContain("Next:");
    expect(output).not.toContain("[Enter]");
    expect(output).not.toContain("\u001B[2J");
    expect(output).not.toContain("\u001B]8;;");
    expect(output).not.toContain("⣿");
  });

  it("renders a connected Feishu project without requiring a Standalone join URL", () => {
    const output = renderFeishuCompletionPage({
      feishuSetup: { state: "connected" },
      projectId: "prj_123",
      workspaceRoot: "/tmp/acme-site",
      tty: false,
    });

    expect(output).toContain("Tenso is hosting this project.");
    expect(output).toContain("Project: acme-site");
    expect(output).toContain("Collaboration surface: Feishu");
    expect(output).toContain("Feishu conversation: connected");
    expect(output).not.toContain("Join URL");
  });

  it("shows a visible-once Feishu connect command when Relay returns one", () => {
    const output = renderFeishuCompletionPage({
      feishuSetup: {
        state: "pairing_required",
        pairing_code: "ABCDEFGHJKLMNPQRSTUV",
        command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
        expires_at: "2026-08-26T00:10:00.000Z",
        visibility: "visible_once",
      },
      projectId: "prj_123",
      workspaceRoot: "/tmp/acme-site",
      tty: false,
    });

    expect(output).toContain("Connect command: /tenso connect ABCDEFGHJKLMNPQRSTUV");
    expect(output).toContain("Connect code expires at: 2026-08-26T00:10:00.000Z");
    expect(output).not.toContain("Join URL");
  });

  it("uses the TTY presentation with logo, border, and hyperlink", () => {
    const output = renderCompletionPage({
      joinUrl: "https://tenso.work/join/visible-token",
      projectId: "prj_123",
      workspaceRoot: "/tmp/acme-site",
      tty: true,
      hyperlinks: true,
    });

    expect(output).toContain("\u001B[2J\u001B[H");
    expect(output).toContain("⣿");
    expect(output).toContain("╭");
    expect(output).toContain("│ Tenso is hosting this project.");
    expect(output).toContain("Join URL: \u001B]8;;https://tenso.work/join/visible-token");
    expect(output).not.toContain("QR code:");
    expect(output).not.toContain("[Enter]");
    expect(output).not.toContain("Next:");
  });
});
