// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import { candidateLadderFromElement, snapshotElement } from "./selection.js";

function visible(element: Element, rect = { top: 10, left: 10, width: 120, height: 36 }): void {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("artifact candidate ladder", () => {
  it("recommends the button when its inner text is selected", () => {
    document.body.innerHTML = `<section aria-label="Members"><button aria-label="Invite"><span>Invite</span></button></section>`;
    const section = document.querySelector("section") as HTMLElement;
    const button = document.querySelector("button") as HTMLButtonElement;
    const span = document.querySelector("span") as HTMLSpanElement;
    visible(section, { top: 0, left: 0, width: 400, height: 240 });
    visible(button);
    visible(span);

    const ladder = candidateLadderFromElement(span);
    expect(ladder).not.toBeNull();
    expect(ladder?.candidates[ladder.recommended_index]?.element).toBe(button);
    expect(ladder?.candidates.map((item) => item.element)).toContain(section);
  });

  it("collapses anonymous wrappers but retains explicit card and toolbar candidates", () => {
    document.body.innerHTML = `
      <section aria-label="Billing" style="border: 1px solid black">
        <div data-tutti-select-target style="background: rgb(255, 255, 255)">
          <div><div><p>Choose a plan</p></div></div>
        </div>
        <div role="toolbar" aria-label="Plan actions"></div>
      </section>`;
    const section = document.querySelector("section") as HTMLElement;
    const card = document.querySelector("[data-tutti-select-target]") as HTMLElement;
    const wrappers = Array.from(card.querySelectorAll("div"));
    const paragraph = document.querySelector("p") as HTMLParagraphElement;
    const toolbar = document.querySelector('[role="toolbar"]') as HTMLElement;
    visible(section, { top: 0, left: 0, width: 500, height: 300 });
    visible(card, { top: 20, left: 20, width: 300, height: 120 });
    wrappers.forEach((item) => visible(item, { top: 30, left: 30, width: 260, height: 70 }));
    visible(paragraph, { top: 40, left: 40, width: 120, height: 24 });
    visible(toolbar, { top: 180, left: 20, width: 300, height: 40 });

    const ladder = candidateLadderFromElement(paragraph);
    expect(ladder?.candidates.map((item) => item.element)).toContain(card);
    expect(ladder?.candidates.map((item) => item.element)).toContain(section);
    expect(ladder?.candidates.map((item) => item.element)).not.toContain(wrappers[0]);

    const toolbarLadder = candidateLadderFromElement(toolbar);
    expect(toolbarLadder?.candidates[toolbarLadder.recommended_index]?.element).toBe(toolbar);
  });

  it("honors explicit select targets and inspect-off subtrees", () => {
    document.body.innerHTML = `
      <section data-tutti-select-target><span>Pricing</span></section>
      <section data-tutti-inspect="off"><button>Secret action</button></section>`;
    const target = document.querySelector("section") as HTMLElement;
    const span = target.querySelector("span") as HTMLSpanElement;
    const excluded = document.querySelector("button") as HTMLButtonElement;
    visible(target);
    visible(span);
    visible(excluded);

    const ladder = candidateLadderFromElement(span);
    expect(ladder?.candidates[ladder.recommended_index]?.element).toBe(target);
    expect(candidateLadderFromElement(excluded)).toBeNull();
  });

  it("never captures form values or contenteditable text", () => {
    document.body.innerHTML = `
      <input aria-label="Email" value="secret@example.com">
      <div contenteditable="true">draft secret</div>`;
    const input = document.querySelector("input") as HTMLInputElement;
    const editable = document.querySelector("div") as HTMLDivElement;
    expect(snapshotElement(input).text_excerpt).toBeUndefined();
    expect(snapshotElement(input).accessible_name).toBe("Email");
    expect(snapshotElement(editable).text_excerpt).toBeUndefined();
  });
});
