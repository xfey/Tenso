import { describe, expect, it } from "vitest";
import { TuttiApiError } from "@tutti/api-client";

import {
  classifyWorkspaceEntryAuthFailure,
  workspaceEntryAuthNotice,
  workspaceEntryAuthPath,
} from "./workspace-entry.js";

function apiError(statusCode: number, code: string): TuttiApiError {
  return new TuttiApiError({
    message: code,
    statusCode,
    code,
    retryable: false,
  });
}

describe("Workspace entry authentication", () => {
  it("classifies missing account and client sessions separately", () => {
    expect(classifyWorkspaceEntryAuthFailure(apiError(401, "unauthorized"))).toBe(
      "account_session",
    );
    expect(classifyWorkspaceEntryAuthFailure(apiError(401, "relay_session_invalid"))).toBe(
      "client_session",
    );
  });

  it("does not redirect non-authentication failures", () => {
    expect(classifyWorkspaceEntryAuthFailure(apiError(403, "forbidden"))).toBeNull();
    expect(classifyWorkspaceEntryAuthFailure(apiError(503, "host_unavailable"))).toBeNull();
    expect(classifyWorkspaceEntryAuthFailure(new Error("Network unavailable"))).toBeNull();
  });

  it("provides bounded notices for each recovery path", () => {
    expect(workspaceEntryAuthNotice("account_session")).toMatchObject({
      title: "Sign in required",
      message: "Sign in to Tenso before opening this workspace.",
    });
    expect(workspaceEntryAuthNotice("client_session")).toMatchObject({
      title: "Workspace session expired",
      message: "Open the project again from Project Center.",
    });
  });

  it("routes each failure to its direct recovery surface", () => {
    expect(workspaceEntryAuthPath("account_session")).toBe("/");
    expect(workspaceEntryAuthPath("client_session")).toBe("/projects");
  });
});
