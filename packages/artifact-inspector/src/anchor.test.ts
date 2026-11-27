// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveArtifactTarget, targetForElement } from "./anchor.js";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("artifact element anchors", () => {
  it("recovers a remounted element with a unique explicit anchor", () => {
    document.body.innerHTML = `<button data-tutti-anchor="members.invite">Invite</button>`;
    const original = document.querySelector("button") as HTMLButtonElement;
    const target = targetForElement(original);
    original.remove();
    document.body.innerHTML = `<div><button data-tutti-anchor="members.invite">Invite</button></div>`;

    const resolution = resolveArtifactTarget(document, target);
    expect(resolution.status).toBe("exact");
    if (resolution.status === "exact") {
      expect(resolution.element).toBe(document.querySelector("button"));
    }
  });

  it("never resolves a duplicated explicit anchor to the first match", () => {
    document.body.innerHTML = `<button data-tutti-anchor="members.invite">Invite</button>`;
    const target = targetForElement(document.querySelector("button") as HTMLButtonElement);
    document.body.innerHTML = `
      <button data-tutti-anchor="members.invite">Invite</button>
      <button data-tutti-anchor="members.invite">Invite</button>`;
    expect(resolveArtifactTarget(document, target).status).toBe("ambiguous");
  });

  it("returns ambiguous for duplicate semantic and selector matches", () => {
    document.body.innerHTML = `<button>Invite</button>`;
    const target = targetForElement(document.querySelector("button") as HTMLButtonElement);
    delete target.anchor.explicit_anchor;
    delete target.anchor.stable_attributes;
    target.anchor.selector_path = [{ root: "document", selector: "button" }];
    document.body.innerHTML = `<button>Invite</button><button>Invite</button>`;
    expect(resolveArtifactTarget(document, target).status).toBe("ambiguous");
  });

  it("falls back to an aria-controls trigger when dynamic content disappears", () => {
    document.body.innerHTML = `
      <button aria-controls="invite-dialog">Open invite</button>
      <div id="invite-dialog" role="dialog" aria-label="Invite people">
        <button>Send invitation</button>
      </div>`;
    const dialogAction = Array.from(document.querySelectorAll("button"))[1] as HTMLButtonElement;
    const target = targetForElement(dialogAction);
    document.querySelector('[role="dialog"]')?.remove();

    const resolution = resolveArtifactTarget(document, target);
    expect(resolution.status).toBe("context_only");
    if (resolution.status === "context_only") {
      expect(resolution.element.textContent).toContain("Open invite");
    }
  });

  it("builds and resolves a segmented path through an open shadow root", () => {
    const host = document.createElement("div");
    host.id = "settings-shell";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<button data-testid="save-settings">Save</button>`;
    document.body.append(host);
    const button = shadow.querySelector("button") as HTMLButtonElement;
    const target = targetForElement(button);

    expect(target.anchor.selector_path.map((segment) => segment.root)).toEqual([
      "document",
      "open_shadow_root",
    ]);
    expect(resolveArtifactTarget(document, target).status).toBe("exact");
  });
});
