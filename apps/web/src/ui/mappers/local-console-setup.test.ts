import { expect, it } from "vitest";
import { createLocalConsoleDraft } from "../../routes/local-console-draft.js";
import { localConsoleCreateSteps, canContinueLocalConsoleStep } from "./local-console-setup.js";

it("starts with the project name for both surfaces, keeping existing opt-in fixed", () => {
  for (const surface of ["standalone", "feishu"] as const) {
    const form = { ...createLocalConsoleDraft(), surface };
    expect(localConsoleCreateSteps(form)).toEqual(["project", "surface", "provider"]);
    expect(localConsoleCreateSteps({ ...form, accessMode: "byok" })).toEqual([
      "project",
      "surface",
      "provider",
      "model",
    ]);
    expect(localConsoleCreateSteps({ ...form, existingProjectId: "existing" })).toEqual([
      "provider",
    ]);
    expect(canContinueLocalConsoleStep("project", form)).toBe(false);
    expect(canContinueLocalConsoleStep("project", { ...form, displayName: "My project" })).toBe(
      true,
    );
    expect(
      canContinueLocalConsoleStep("project", {
        ...form,
        displayName: "My project",
        folderMode: "existing",
      }),
    ).toBe(false);
    expect(
      canContinueLocalConsoleStep("project", {
        ...form,
        displayName: "My project",
        folderMode: "existing",
        workspacePath: "/work/project",
      }),
    ).toBe(true);
  }
});

it("validates the whole desktop form before launching, including folder import and custom access", () => {
  const form = { ...createLocalConsoleDraft(), displayName: "Weekend notes" };
  expect(localConsoleCreateSteps(form, true)).toEqual(["project"]);
  expect(canContinueLocalConsoleStep("project", form, true)).toBe(true);
  expect(canContinueLocalConsoleStep("project", { ...form, displayName: " " }, true)).toBe(false);
  expect(canContinueLocalConsoleStep("project", { ...form, folderMode: "existing" }, true)).toBe(
    false,
  );
  const custom = {
    ...form,
    accessMode: "byok" as const,
    baseUrl: "https://models.example/v1",
    apiKey: "test-only",
    model: "test",
  };
  expect(canContinueLocalConsoleStep("project", custom, true)).toBe(true);
  for (const field of ["baseUrl", "apiKey", "model"])
    expect(canContinueLocalConsoleStep("project", { ...custom, [field]: " " }, true)).toBe(false);
  expect(localConsoleCreateSteps({ ...form, existingProjectId: "existing" }, true)).toEqual([
    "provider",
  ]);
});
