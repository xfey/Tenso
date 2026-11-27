import { describe, expect, it, vi } from "vitest";

import {
  beginWorkspaceArtifactFeedbackDraft,
  isWorkspaceArtifactFeedbackDraftStale,
  startWorkspaceArtifactPreviewLeaseLoop,
} from "./workspace-artifact-runtime.js";

describe("Workspace Artifact feedback draft", () => {
  it("preserves a same-generation tab draft and replaces stale anchors explicitly", () => {
    const draft = {
      previewGeneration: "generation_1",
      annotations: [],
    };

    expect(beginWorkspaceArtifactFeedbackDraft(draft, "generation_1")).toBe(draft);
    expect(isWorkspaceArtifactFeedbackDraftStale(draft, "generation_2")).toBe(true);
    expect(beginWorkspaceArtifactFeedbackDraft(draft, "generation_2")).toEqual({
      previewGeneration: "generation_2",
      annotations: [],
    });
  });
});

describe("Workspace Artifact preview lease", () => {
  it("keeps one single-flight lease cadence for the project runtime", async () => {
    let intervalCallback: (() => void) | undefined;
    let resolveRenewal: (() => void) | undefined;
    const renew = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRenewal = resolve;
        }),
    );
    const onInitialRenewed = vi.fn();
    const clearIntervalFn = vi.fn();
    const stop = startWorkspaceArtifactPreviewLeaseLoop({
      renew,
      onInitialRenewed,
      intervalMs: 20_000,
      setIntervalFn: ((callback: () => void) => {
        intervalCallback = callback;
        return 1;
      }) as typeof window.setInterval,
      clearIntervalFn,
    });

    expect(renew).toHaveBeenCalledTimes(1);
    intervalCallback?.();
    expect(renew).toHaveBeenCalledTimes(1);

    resolveRenewal?.();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(onInitialRenewed).toHaveBeenCalledTimes(1);

    intervalCallback?.();
    expect(renew).toHaveBeenCalledTimes(2);
    resolveRenewal?.();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(onInitialRenewed).toHaveBeenCalledTimes(1);

    stop();
    expect(clearIntervalFn).toHaveBeenCalledWith(1);
  });

  it("does not publish an initial renewal after the runtime is stopped", async () => {
    let resolveRenewal: (() => void) | undefined;
    const onInitialRenewed = vi.fn();
    const stop = startWorkspaceArtifactPreviewLeaseLoop({
      renew: () =>
        new Promise<void>((resolve) => {
          resolveRenewal = resolve;
        }),
      onInitialRenewed,
      setIntervalFn: (() => 1) as unknown as typeof window.setInterval,
      clearIntervalFn: vi.fn(),
    });

    stop();
    resolveRenewal?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(onInitialRenewed).not.toHaveBeenCalled();
  });
});
