import { describe, expect, it } from "vitest";

import { localConsolePackageUpdateAction } from "./local-console-package-update.js";

describe("Local Console package update presentation", () => {
  it("hides unsupported states and up-to-date states with a verified target", () => {
    expect(
      localConsolePackageUpdateAction({
        update: {
          current_version: "0.1.61",
          status: "blocked",
          can_update: false,
          reason_code: "installation_not_global",
        },
        checking: false,
        starting: false,
      }),
    ).toBeUndefined();
    expect(
      localConsolePackageUpdateAction({
        update: {
          current_version: "0.1.62",
          latest_version: "0.1.62",
          status: "up_to_date",
          can_update: false,
        },
        checking: false,
        starting: false,
      }),
    ).toBeUndefined();
  });

  it("enables only a fully ready update", () => {
    expect(
      localConsolePackageUpdateAction({
        update: {
          current_version: "0.1.61",
          latest_version: "0.1.62",
          status: "ready",
          can_update: true,
        },
        checking: false,
        starting: false,
      }),
    ).toEqual({ label: "Restart and Update", disabled: false });
  });

  it("keeps blocked and active transactions disabled with bounded guidance", () => {
    expect(
      localConsolePackageUpdateAction({
        update: {
          current_version: "0.1.61",
          latest_version: "0.1.62",
          status: "blocked",
          can_update: false,
          reason_code: "host_busy",
        },
        checking: false,
        starting: false,
      }),
    ).toEqual({
      label: "Restart and Update",
      disabled: true,
      description: "Wait for active project work or questions to finish.",
    });
    expect(
      localConsolePackageUpdateAction({
        update: {
          current_version: "0.1.61",
          latest_version: "0.1.62",
          status: "updating",
          can_update: false,
          phase: "installing",
        },
        checking: false,
        starting: false,
      }),
    ).toEqual({
      label: "Updating…",
      disabled: true,
      description: "Installing the new Tenso version.",
    });
  });

  it("uses one conservative reason for a managed Host that cannot be verified", () => {
    expect(
      localConsolePackageUpdateAction({
        update: {
          current_version: "0.1.61",
          latest_version: "0.1.62",
          status: "blocked",
          can_update: false,
          reason_code: "host_identity_unverified",
        },
        checking: false,
        starting: false,
      }),
    ).toEqual({
      label: "Restart and Update",
      disabled: true,
      description: "Stop or reopen the affected project before updating.",
    });
  });
});
