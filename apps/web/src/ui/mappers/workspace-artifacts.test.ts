import { createUiTranslator } from "@tutti/shared/i18n";
import type { ArtifactProjection } from "@tutti/api-client";
import { describe, expect, it } from "vitest";

import {
  mapArtifactPanelState,
  mapArtifactSidebarSignalFromPanelState,
  mapArtifactSidebarSignalFromProjection,
} from "./workspace-artifacts.js";

const readyArtifact: ArtifactProjection = {
  status: "declared",
  preview_generation: "artifact_preview_1",
  artifact: {
    title: "App Preview",
    kind: "server",
    network: false,
  },
  preview: {
    status: "ready",
    url: "/artifacts/preview/?g=artifact_preview_1",
  },
};

describe("Workspace Artifact view mapping", () => {
  it("waits for an isolated bootstrap URL instead of exposing the Host raw path", () => {
    const state = mapArtifactPanelState(readyArtifact, { pending: true });

    expect(state).toMatchObject({ status: "declared", previewStatus: "starting" });
    expect(state).not.toHaveProperty("previewUrl");
  });

  it("renders the Relay bootstrap URL and maps issue failures to the existing failed state", () => {
    const bootstrapUrl =
      "https://opaque.preview.tenso.work/__tutti_preview_bootstrap#token=visible-once";

    expect(
      mapArtifactPanelState(readyArtifact, { previewUrl: bootstrapUrl, pending: false }),
    ).toMatchObject({
      status: "declared",
      previewStatus: "ready",
      previewUrl: bootstrapUrl,
    });
    expect(
      mapArtifactPanelState(readyArtifact, {
        pending: false,
        errorMessage: "Preview session is unavailable",
      }),
    ).toMatchObject({
      status: "declared",
      previewStatus: "failed",
      errorMessage: "Preview session is unavailable",
    });
  });

  it("keeps the Host idle state without issuing an iframe URL", () => {
    expect(
      mapArtifactPanelState({ ...readyArtifact, preview: { status: "idle" } }, { pending: false }),
    ).toMatchObject({ status: "declared", previewStatus: "idle" });
  });

  it("uses updating only when an active Run has no usable existing preview", () => {
    expect(
      mapArtifactPanelState({ status: "not_declared" }, { pending: false }, { runActive: true }),
    ).toEqual({ status: "updating" });
    expect(
      mapArtifactPanelState(
        {
          ...readyArtifact,
          preview: { status: "failed", error_message: "Preview process exited" },
        },
        { pending: false },
        { runActive: true },
      ),
    ).toEqual({ status: "updating" });
    expect(
      mapArtifactPanelState(
        readyArtifact,
        { previewUrl: "https://opaque.preview.tenso.work/bootstrap", pending: false },
        { runActive: true },
      ),
    ).toMatchObject({
      status: "declared",
      previewStatus: "ready",
      previewUrl: "https://opaque.preview.tenso.work/bootstrap",
    });
  });

  it("shows the formal preview failure after the accepted Run is no longer active", () => {
    expect(
      mapArtifactPanelState(
        {
          ...readyArtifact,
          preview: {
            status: "failed",
            error_message: "Accepted preview failed to start",
          },
        },
        { pending: false },
      ),
    ).toMatchObject({
      status: "declared",
      previewStatus: "failed",
      errorMessage:
        "The preview could not be loaded. Refresh to check it; the existing task result is unchanged.",
    });
  });

  it("shows Live only for a ready Host projection", () => {
    expect(mapArtifactSidebarSignalFromProjection(readyArtifact)).toEqual({ status: "live" });

    for (const artifact of [
      undefined,
      { status: "not_declared" } as const,
      {
        status: "invalid",
        error: { code: "invalid_json", message: "Invalid manifest" },
      } as const,
      { ...readyArtifact, preview: { status: "idle" as const } },
      { ...readyArtifact, preview: { status: "starting" as const } },
      { ...readyArtifact, preview: { status: "failed" as const } },
    ]) {
      expect(mapArtifactSidebarSignalFromProjection(artifact)).toEqual({ status: "hidden" });
    }
  });

  it("derives the Artifacts-page signal from its final panel state", () => {
    expect(
      mapArtifactSidebarSignalFromPanelState({
        status: "declared",
        title: "App Preview",
        previewStatus: "ready",
        previewUrl: "https://opaque.preview.tenso.work/bootstrap",
      }),
    ).toEqual({ status: "live" });

    for (const state of [
      { status: "loading" } as const,
      { status: "not_declared" } as const,
      { status: "invalid", message: "Invalid manifest" } as const,
      { status: "updating" } as const,
      {
        status: "declared",
        title: "App Preview",
        previewStatus: "idle",
      } as const,
      {
        status: "declared",
        title: "App Preview",
        previewStatus: "starting",
      } as const,
      {
        status: "declared",
        title: "App Preview",
        previewStatus: "failed",
      } as const,
    ]) {
      expect(mapArtifactSidebarSignalFromPanelState(state)).toEqual({ status: "hidden" });
    }
  });
});

it("localizes typed preview failure without exposing the raw process exception or changing task state", () => {
  const view = mapArtifactPanelState(
    {
      ...readyArtifact,
      preview: {
        status: "failed",
        error_code: "artifact_preview_process_stopped",
        error_message: "private process exception",
      },
    },
    { pending: false },
    {},
    createUiTranslator("zh-Hans"),
  );
  expect(view).toMatchObject({ status: "declared", previewStatus: "failed" });
  expect(JSON.stringify(view)).toContain("预览进程已停止");
  expect(JSON.stringify(view)).not.toContain("private process exception");
});
