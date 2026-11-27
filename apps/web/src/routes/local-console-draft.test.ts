import { describe, expect, it } from "vitest";

import {
  createLocalConsoleDraft,
  defaultProjectName,
  updateLocalConsoleDraftWorkspace,
  localConsoleProjectMetadata,
} from "./local-console-draft.js";

describe("Local Console create draft", () => {
  it("derives the default project name from POSIX and Windows-style folder paths", () => {
    expect(defaultProjectName("/workspace/website/")).toBe("website");
    expect(defaultProjectName("C:\\workspace\\launch-room\\")).toBe("launch-room");
    expect(defaultProjectName("  ")).toBe("");
  });

  it("tracks the folder-derived name until the user edits it", () => {
    const draft = createLocalConsoleDraft("/workspace/website");
    expect(draft.displayName).toBe("website");
    expect(updateLocalConsoleDraftWorkspace(draft, "/workspace/storefront", false)).toMatchObject({
      workspacePath: "/workspace/storefront",
      displayName: "storefront",
    });
    expect(
      updateLocalConsoleDraftWorkspace(
        { ...draft, displayName: "Marketing site" },
        "/workspace/storefront",
        true,
      ),
    ).toMatchObject({
      workspacePath: "/workspace/storefront",
      displayName: "Marketing site",
    });
  });
  it("starts without a folder and keeps entered metadata for either surface", () => {
    const draft = createLocalConsoleDraft();
    expect(draft).toMatchObject({
      folderMode: "new",
      displayName: "",
      workspacePath: "",
      parentDirectory: "",
    });
    for (const surface of ["standalone", "feishu"] as const) {
      expect(
        localConsoleProjectMetadata({
          ...draft,
          surface,
          displayName: " My idea ",
          description: " My goal ",
        }),
      ).toEqual({ display_name: "My idea", description: "My goal" });
    }
  });
});
