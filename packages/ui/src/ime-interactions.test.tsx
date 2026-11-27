// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { RoundCard } from "./components/workspace/clarification.js";
import { ArtifactCommentsRail } from "./components/workspace/artifact-feedback.js";
import { InlineEditableText } from "./components/workspace/inline-editable-text.js";
import { ComboboxShell } from "./components/primitives/index.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
async function interact(callback: () => void) {
  await act(() => {
    callback();
    return Promise.resolve();
  });
}
function mount() {
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  return element;
}
async function key(element: Element, keyValue: string, keyCode: number, isComposing = false) {
  await interact(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: keyValue,
        keyCode,
        isComposing,
      }),
    );
  });
}
afterEach(async () => {
  await interact(() => root.unmount());
  document.body.replaceChildren();
});

it("does not send a clarification reply on IME Enter, and clears on deliberate send", async () => {
  const element = mount(),
    sent = vi.fn();
  function Harness() {
    const [draft, setDraft] = useState("已经确认的中文");
    return (
      <RoundCard
        title="Question"
        summary="Question"
        request="Reply"
        messages={[]}
        draft={draft}
        onDraftChange={setDraft}
        onSubmitRound={() => {}}
        onSendMessage={(event) => {
          event.preventDefault();
          sent(draft);
          setDraft("");
        }}
      />
    );
  }
  await interact(() => root.render(<Harness />));
  const editor = element.querySelector('[role="textbox"]')!;
  await key(editor, "Enter", 13, true);
  await key(editor, "Enter", 229);
  expect(sent).not.toHaveBeenCalled();
  expect(editor.textContent).toBe("已经确认的中文");
  await key(editor, "Enter", 13);
  expect(sent.mock.calls).toEqual([["已经确认的中文"]]);
  expect(editor.textContent).toBe("");
});

it("does not add an Artifact comment while confirming IME text", async () => {
  const element = mount(),
    add = vi.fn();
  await interact(() =>
    root.render(
      <ArtifactCommentsRail
        author="Ada"
        avatar={null}
        comment="调整这里"
        annotations={[]}
        selectedTarget={{ elementKind: "control", tagName: "button", accessibleName: "Save" }}
        onCommentChange={() => {}}
        onAddAnnotation={add}
        onCancelSelection={() => {}}
        onRemoveAnnotation={() => {}}
        onReset={() => {}}
      />,
    ),
  );
  const editor = element.querySelector("textarea")!;
  await key(editor, "Enter", 13, true);
  await key(editor, "Enter", 229);
  expect(add).not.toHaveBeenCalled();
  await key(editor, "Enter", 13);
  expect(add).toHaveBeenCalledTimes(1);
});

it("keeps inline editing open for IME Enter/Escape", async () => {
  const element = mount();
  await interact(() =>
    root.render(
      <InlineEditableText
        value="项目"
        placeholder="Name"
        ariaLabel="Name"
        maxLength={120}
        onUpdate={() => {}}
      />,
    ),
  );
  await interact(() => element.querySelector("button")!.click());
  const editor = element.querySelector("input")!;
  await key(editor, "Enter", 13, true);
  await key(editor, "Enter", 229);
  await key(editor, "Escape", 229);
  expect(element.querySelector("input")).toBe(editor);
  await key(editor, "Escape", 27);
  expect(element.querySelector("input")).toBeNull();
});

it("does not choose a model suggestion or call a shortcut during IME confirmation", async () => {
  const element = mount(),
    change = vi.fn(),
    shortcut = vi.fn();
  await interact(() =>
    root.render(
      <ComboboxShell
        value=""
        options={["DeepSeek", "GPT"]}
        defaultOpen
        onValueChange={change}
        onKeyDown={shortcut}
      />,
    ),
  );
  const editor = element.querySelector("input")!;
  await key(editor, "ArrowDown", 229);
  await key(editor, "Enter", 229);
  expect(change).not.toHaveBeenCalled();
  expect(shortcut).not.toHaveBeenCalled();
  await key(editor, "Enter", 13);
  expect(change).toHaveBeenCalledWith("DeepSeek");
});
