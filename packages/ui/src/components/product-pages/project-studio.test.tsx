// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioProjectDetails, StudioProjectRow } from "./project-studio.js";

describe("Studio inline project details", () => {
  let container: HTMLDivElement;
  let root: Root;
  let frame: FrameRequestCallback | undefined;
  const select = vi.fn();
  const open = vi.fn();
  const scroll = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    frame = undefined;
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        frame = callback;
        return 1;
      }),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(scroll);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  });

  const render = (selected = false, title = "Design team") =>
    act(() => {
      root.render(
        <StudioProjectRow
          title={title}
          status="online"
          meta="Tenso Workspace · Owner"
          local={false}
          selected={selected}
          onSelect={select}
          action={<button onClick={open}>Open</button>}
        >
          <StudioProjectDetails title={title} actions={<button>Project settings</button>}>
            <p>Project details</p>
          </StudioProjectDetails>
        </StudioProjectRow>,
      );
    });

  it("associates the toggle with adjacent details and keeps primary actions independent", () => {
    render();
    const toggle = container.querySelector<HTMLButtonElement>(".studio-project-select")!;
    const controlled = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(controlled.hidden).toBe(true);
    expect(container.querySelector(".studio-details")).toBeNull();
    act(() => container.querySelector<HTMLButtonElement>(".studio-row-actions button")!.click());
    expect(open).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
    act(() => toggle.click());
    expect(select).toHaveBeenCalledTimes(1);
    render(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(controlled.hidden).toBe(false);
    expect(controlled.previousElementSibling).toBe(container.querySelector(".studio-project-row"));
    expect(controlled.querySelector(".studio-details")).not.toBeNull();
    expect(controlled.querySelector("h2")).toBeNull();
    act(() => container.querySelector<HTMLButtonElement>(".studio-row-actions button")!.click());
    expect(select).toHaveBeenCalledTimes(1);
    render(false);
    expect(controlled.hidden).toBe(true);
    expect(controlled.childElementCount).toBe(0);
  });

  it("does not scroll an already visible expansion", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      top: 100,
      bottom: 300,
    } as DOMRect);
    render(true);
    act(() => frame?.(0));
    expect(scroll).not.toHaveBeenCalled();
  });

  it.each([false, true])("reveals once per expansion (reduced motion: %s)", (reduced) => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: reduced } as MediaQueryList);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      top: 700,
      bottom: window.innerHeight + 150,
    } as DOMRect);
    render();
    expect(frame).toBeUndefined();
    render(true);
    act(() => frame?.(0));
    expect(scroll).toHaveBeenCalledExactlyOnceWith({
      block: "nearest",
      inline: "nearest",
      behavior: reduced ? "instant" : "smooth",
    });
    frame = undefined;
    render(true, "Updated title");
    expect(frame).toBeUndefined();
    expect(scroll).toHaveBeenCalledTimes(1);
    render(false);
    render(true);
    act(() => frame?.(0));
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it("cancels scheduled reveal when collapsed before the next frame", () => {
    render(true);
    expect(frame).toBeDefined();
    render(false);
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  });
});
