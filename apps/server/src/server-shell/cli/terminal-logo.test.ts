import { describe, expect, it } from "vitest";

import { renderTuttiTerminalLogo } from "./terminal-logo.js";

describe("terminal Tenso logo", () => {
  it("falls back to plain text outside a TTY", () => {
    expect(renderTuttiTerminalLogo({ tty: false })).toBe("Tenso");
  });

  it("renders a compact Braille logo for TTY output", () => {
    const logo = renderTuttiTerminalLogo({ tty: true, color: false });

    expect(logo).toContain("⣿");
    expect(logo.split("\n")).toHaveLength(9);
  });

  it("does not emit ANSI styling for the logo", () => {
    expect(renderTuttiTerminalLogo({ tty: true })).not.toContain("\u001B[");
    expect(renderTuttiTerminalLogo({ tty: true, color: false })).not.toContain("\u001B[");
  });
});
