// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ScratchpadPanel } from "./components/workspace/scratchpad.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
async function interact(callback: () => void) {
  await act(() => {
    callback();
    return Promise.resolve();
  });
}

it("reaches all Scratchpad history pages using only the visible dots", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await interact(() => {
      root.render(
        <ScratchpadPanel
          title="Current"
          summary=""
          sections={[]}
          pages={Array.from({ length: 12 }, (_, i) => ({
            key: `history-${i}`,
            title: `Scope ${i + 1}`,
            summary: `Summary ${i + 1}`,
            sections: [],
            submitted: true,
          }))}
        />,
      );
    });
    expect(element.querySelector(".scratchpad-head")?.textContent).toBe("Scope 12");
    expect(element.querySelector(".dot-pager-arrow")).toBeNull();
    const visibleDots = () => [
      ...element.querySelectorAll<HTMLButtonElement>('.dot-pager-page:not([aria-hidden="true"])'),
    ];
    // Each edge dot shifts the window, including histories longer than seven pages.
    for (const target of ["Scope 6", "Scope 3", "Scope 1"]) {
      await interact(() => visibleDots()[0]!.click());
      expect(element.querySelector(".scratchpad-head")?.textContent).toBe(target);
    }
    for (const target of ["Scope 7", "Scope 10", "Scope 12"]) {
      await interact(() => visibleDots().at(-1)!.click());
      expect(element.querySelector(".scratchpad-head")?.textContent).toBe(target);
    }
    expect(element.querySelector('[aria-current="page"]')?.getAttribute("aria-label")).toBe(
      "Scratchpad page 12",
    );
    expect(visibleDots()).toHaveLength(7);
  } finally {
    await interact(() => root.unmount());
    element.remove();
  }
});

it("keeps a submitted task reachable above a long Scratchpad document", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let openedTask: string | undefined;
  try {
    await interact(() => {
      root.render(
        <ScratchpadPanel
          presentation="document"
          title="Current"
          summary=""
          sections={[]}
          onOpenCompiledTask={(taskId) => {
            openedTask = taskId;
          }}
          pages={[
            {
              key: "submitted",
              title: "Photo journal",
              summary: "A quiet place for photographs.",
              submitted: true,
              sections: [
                {
                  id: "confirmed",
                  label: "Confirmed",
                  rows: Array.from({ length: 30 }, (_, i) => ({
                    kind: "confirmed",
                    text: `Decision ${i}`,
                  })),
                },
              ],
              compiledTasks: [
                {
                  taskId: "task-1",
                  title: "Build the gallery",
                  moduleName: "Gallery",
                  status: "done",
                },
              ],
            },
          ]}
        />,
      );
    });
    const summary = element.querySelector(".scratchpad-summary")!;
    const receipt = summary.nextElementSibling!;
    expect(receipt.classList.contains("scratchpad-submitted-receipt")).toBe(true);
    expect(receipt.nextElementSibling?.classList.contains("scratchpad-section")).toBe(true);
    await interact(() => receipt.querySelector<HTMLButtonElement>("button")!.click());
    expect(openedTask).toBe("task-1");
    expect(element.querySelector<HTMLButtonElement>(".scratchpad-submit-button")?.disabled).toBe(
      true,
    );
  } finally {
    await interact(() => root.unmount());
    element.remove();
  }
});
