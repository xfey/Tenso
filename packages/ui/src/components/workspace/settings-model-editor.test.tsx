// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsModelEditor } from "./settings-model-editor.js";

describe("SettingsModelEditor", () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    document.body.replaceChildren();
  });

  it("keeps the model from the start of editing as the first concurrency baseline", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onUpdate = vi
      .fn()
      .mockResolvedValueOnce({ kind: "stale", currentValue: "model-b" })
      .mockResolvedValueOnce({ kind: "failed" });

    act(() => {
      root.render(
        <SettingsModelEditor
          value="model-a"
          options={["model-a", "model-b", "model-c"]}
          maxLength={256}
          canEdit
          onUpdate={onUpdate}
        />,
      );
    });
    act(() => {
      container.querySelector<HTMLButtonElement>(".settings-model-change-button")?.click();
    });

    act(() => {
      Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'))
        .find((option) => option.textContent === "model-c")
        ?.click();
    });
    act(() => {
      root.render(
        <SettingsModelEditor
          value="model-b"
          options={["model-a", "model-b", "model-c"]}
          maxLength={256}
          canEdit
          onUpdate={onUpdate}
        />,
      );
    });

    await act(async () => {
      container
        .querySelector<HTMLFormElement>('form[aria-label="Change model"]')
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await act(async () => {
      container
        .querySelector<HTMLFormElement>('form[aria-label="Change model"]')
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(onUpdate).toHaveBeenNthCalledWith(1, "model-c", "model-a");
    expect(onUpdate).toHaveBeenNthCalledWith(2, "model-c", "model-b");

    act(() => root.unmount());
  });
});
