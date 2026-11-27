import { describe, expect, it } from "vitest";

import { installVisualViewportSizing } from "./viewport.js";

describe("visual viewport sizing", () => {
  it("publishes visual viewport geometry and removes listeners on cleanup", () => {
    const properties = new Map<string, string>();
    const visualViewport = Object.assign(new EventTarget(), {
      height: 640,
      offsetTop: 0,
    });
    const browserWindow = Object.assign(new EventTarget(), {
      innerHeight: 844,
      visualViewport,
    }) as unknown as Window;
    const documentRoot = {
      documentElement: {
        style: {
          setProperty(name: string, value: string) {
            properties.set(name, value);
          },
          removeProperty(name: string) {
            const previous = properties.get(name) ?? "";
            properties.delete(name);
            return previous;
          },
        },
      },
    } as unknown as Document;

    const cleanup = installVisualViewportSizing(documentRoot, browserWindow);

    expect(properties.get("--tutti-viewport-height")).toBe("640px");
    expect(properties.get("--tutti-viewport-offset-top")).toBe("0px");

    visualViewport.height = 412;
    visualViewport.offsetTop = 18;
    visualViewport.dispatchEvent(new Event("resize"));

    expect(properties.get("--tutti-viewport-height")).toBe("412px");
    expect(properties.get("--tutti-viewport-offset-top")).toBe("18px");

    cleanup();
    expect(properties.size).toBe(0);

    visualViewport.height = 300;
    visualViewport.dispatchEvent(new Event("resize"));
    expect(properties.size).toBe(0);
  });
});
