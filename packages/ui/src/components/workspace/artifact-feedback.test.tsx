// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Avatar } from "../avatar.js";
import { ArtifactCommentsRail } from "./artifact-feedback.js";

const selectedTarget = {
  elementKind: "control" as const,
  tagName: "button",
  role: "button",
  accessibleName: "Invite",
};

describe("ArtifactCommentsRail", () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    document.body.replaceChildren();
  });

  function renderRail() {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onAddAnnotation = vi.fn<() => void>();
    const onCancelSelection = vi.fn<() => void>();
    act(() => {
      root.render(
        <ArtifactCommentsRail
          author="Ada"
          avatar={<Avatar label="Ada" initials="AD" tone="green" />}
          comment="Increase the visual priority."
          annotations={[]}
          selectedTarget={selectedTarget}
          onCommentChange={() => undefined}
          onAddAnnotation={onAddAnnotation}
          onCancelSelection={onCancelSelection}
          onRemoveAnnotation={() => undefined}
          onReset={() => undefined}
        />,
      );
    });
    return { container, onAddAnnotation, onCancelSelection, root };
  }

  it("submits with Enter while preserving modified Enter for a newline", () => {
    const { container, onAddAnnotation, root } = renderRail();
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
    expect(textarea).not.toBeNull();

    const enterAccepted = textarea?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(enterAccepted).toBe(false);
    expect(onAddAnnotation).toHaveBeenCalledTimes(1);

    const shiftEnterAccepted = textarea?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(shiftEnterAccepted).toBe(true);
    expect(onAddAnnotation).toHaveBeenCalledTimes(1);

    const commandEnterAccepted = textarea?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(commandEnterAccepted).toBe(true);
    expect(onAddAnnotation).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
  });

  it("cancels the selected element from its own comment card", () => {
    const { container, onCancelSelection, root } = renderRail();
    expect(container.querySelector('[aria-label="Close comments"]')).toBeNull();
    act(() => {
      container.querySelector<HTMLButtonElement>('[aria-label="Cancel selected element"]')?.click();
    });
    expect(onCancelSelection).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
  });

  it("removes a batched comment from that comment card", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onRemoveAnnotation = vi.fn<(index: number) => void>();
    act(() => {
      root.render(
        <ArtifactCommentsRail
          author="Ada"
          avatar={<Avatar label="Ada" initials="AD" tone="green" />}
          comment=""
          annotations={[
            {
              key: "comment-1",
              documentUrl: "/members",
              comment: "Increase the visual priority.",
              time: "2026-08-24 10:30",
              target: selectedTarget,
            },
          ]}
          onCommentChange={() => undefined}
          onAddAnnotation={() => undefined}
          onCancelSelection={() => undefined}
          onRemoveAnnotation={onRemoveAnnotation}
          onReset={() => undefined}
        />,
      );
    });

    act(() => {
      container.querySelector<HTMLButtonElement>('[aria-label="Remove comment 1"]')?.click();
    });
    expect(onRemoveAnnotation).toHaveBeenCalledWith(0);

    act(() => root.unmount());
  });
});
