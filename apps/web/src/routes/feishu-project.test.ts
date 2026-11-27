import type { QueryClient } from "@tanstack/react-query";

import { createClarificationRoundRef, createRelayProjectRef } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { TuttiApiError } from "@tutti/api-client";

import {
  FEISHU_WEB_RELEASE,
  FeishuProjectOpenError,
  feishuProjectDiagnosticView,
  feishuProjectErrorMessage,
  withFeishuActionDiagnostics,
  feishuProjectFailureText,
} from "./feishu-diagnostics.js";
import { readFeishuProjectInitialTab } from "./feishu-project.js";
import { readFeishuDocumentAuthorizationIntent } from "./feishu-project.js";
import {
  feishuProjectQueryKeys,
  invalidateFeishuProjectQueries,
  invalidateFeishuProjectRoot,
  shouldRunFeishuFocusFallback,
} from "./feishu-project-events.js";

const diagnostics = {
  diagnosticId: `fdiag_${"a".repeat(32)}`,
  webRelease: FEISHU_WEB_RELEASE,
};

function unavailable(): TuttiApiError {
  return new TuttiApiError({
    message: "Internal server error",
    statusCode: 503,
    code: "internal_error",
    retryable: true,
  });
}

function unauthorized(): TuttiApiError {
  return new TuttiApiError({
    message: "Unauthorized",
    statusCode: 401,
    code: "unauthorized",
    retryable: false,
  });
}

describe("Feishu project entry errors", () => {
  it("does not report an HTML 404 as a disconnected project", () => {
    const error = new FeishuProjectOpenError(
      "scratchpad",
      new TuttiApiError({
        statusCode: 404,
        code: "response_parse_error",
        message: "private HTML",
        retryable: false,
        details: { reason_code: "invalid_json_response" },
      }),
      diagnostics,
    );
    expect(feishuProjectErrorMessage(error)).toContain("unexpected server response");
    expect(feishuProjectFailureText(error, diagnostics)).not.toContain("HTTP 404");
    expect(feishuProjectDiagnosticView(error, diagnostics)).toMatchObject({
      stage: "scratchpad",
      reasonCode: "invalid_json_response",
      httpStatus: 404,
    });
    expect(feishuProjectFailureText(error, diagnostics)).not.toContain("private HTML");
  });

  it.each([
    [401, "session expired"],
    [429, "Too many requests"],
    [502, "could not complete this request"],
  ])("gives specific recovery for HTTP %s", (statusCode, message) => {
    expect(
      feishuProjectErrorMessage(
        new TuttiApiError({
          statusCode,
          code: "internal_error",
          message: "private payload",
          retryable: false,
        }),
      ),
    ).toContain(message);
  });

  it("uses a unique bounded diagnostic for each command without retrying it", async () => {
    const ids: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await withFeishuActionDiagnostics("clarification_submit", (request) => {
          ids.push(request.diagnosticId);
          return Promise.reject(unavailable());
        });
        expect.fail("Expected failure");
      } catch (error) {
        expect(feishuProjectDiagnosticView(error, diagnostics)).toMatchObject({
          diagnosticId: ids[attempt],
          stage: "clarification_submit",
          httpStatus: 503,
        });
      }
    }
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => /^fdiag_[a-f0-9]{32}$/u.test(id))).toBe(true);
  });
  it("accepts Tasks, Artifacts and Timeline views and retires Skills to Project", () => {
    expect(readFeishuProjectInitialTab("?project=fixture&view=skills")).toBe("project");
    expect(readFeishuProjectInitialTab("?project=fixture&view=work")).toBe("work");
    expect(readFeishuProjectInitialTab("?project=fixture&view=references")).toBe("project");
    expect(readFeishuProjectInitialTab("?project=fixture&view=artifacts")).toBe("artifacts");
    expect(readFeishuProjectInitialTab("?project=fixture&view=project")).toBe("project");
    expect(readFeishuProjectInitialTab("?project=fixture&view=work&view=project")).toBe("project");
    expect(readFeishuProjectInitialTab("?project=fixture&view=timeline")).toBe("timeline");
  });

  it("accepts only one explicit Docx authorization live-smoke intent", () => {
    expect(readFeishuDocumentAuthorizationIntent("?authorize=docx")).toBe(true);
    expect(readFeishuDocumentAuthorizationIntent("?authorize=docx&view=references")).toBe(true);
    expect(readFeishuDocumentAuthorizationIntent("?authorize=wiki")).toBe(false);
    expect(readFeishuDocumentAuthorizationIntent("?authorize=docx&authorize=docx")).toBe(false);
  });

  it("keeps Docx authorization failures on their dedicated diagnostic stage", () => {
    expect(
      feishuProjectDiagnosticView(
        new FeishuProjectOpenError("document_authorization_exchange", unauthorized(), diagnostics),
        diagnostics,
      ),
    ).toMatchObject({
      stage: "document_authorization_exchange",
      httpStatus: 401,
      reasonCode: "unauthorized",
    });
  });

  it("does not report a platform authorization failure as a local Host outage", () => {
    expect(
      feishuProjectErrorMessage(
        new FeishuProjectOpenError("authorization_exchange", unavailable(), diagnostics),
      ),
    ).toBe(
      "Feishu could not verify your identity or project group access. Try again after the app permissions are available.",
    );
  });

  it("keeps a rejected platform code inside the authorization boundary", () => {
    expect(
      feishuProjectErrorMessage(
        new FeishuProjectOpenError("authorization_exchange", unauthorized(), diagnostics),
      ),
    ).toBe(
      "Feishu could not verify your identity or project group access. Try again after the app permissions are available.",
    );
  });

  it("keeps the local runtime message for the Host bootstrap boundary", () => {
    expect(
      feishuProjectErrorMessage(
        new FeishuProjectOpenError("host_bootstrap", unavailable(), diagnostics),
      ),
    ).toBe("The project’s local Tenso runtime is offline or temporarily unavailable.");
  });

  it("keeps browser handoff recovery inside the Feishu entry", () => {
    expect(
      feishuProjectErrorMessage(
        new FeishuProjectOpenError("browser_session_restore", unauthorized(), diagnostics),
      ),
    ).toBe(
      "This browser session expired. Reopen the project from Feishu and start the browser fallback again.",
    );
    expect(
      feishuProjectErrorMessage(
        new FeishuProjectOpenError("browser_handoff_consume", unauthorized(), diagnostics),
      ),
    ).toBe(
      "This browser handoff expired or was already used. Reopen the project from Feishu and try again.",
    );
  });

  it("keeps one attempt ID, release, stage, HTTP status, and stable reason", () => {
    const error = new TuttiApiError({
      message: "Internal server error",
      statusCode: 503,
      code: "internal_error",
      retryable: true,
      details: {
        reason_code: "feishu_conversation_membership_unavailable",
        authorization_stage: "conversation_membership",
        platform_code: 99,
      },
    });
    expect(
      feishuProjectDiagnosticView(
        new FeishuProjectOpenError("authorization_exchange", error, diagnostics),
        diagnostics,
      ),
    ).toMatchObject({
      diagnosticId: diagnostics.diagnosticId,
      webRelease: FEISHU_WEB_RELEASE,
      stage: "authorization_exchange",
      errorKind: "internal_error",
      httpStatus: 503,
      reasonCode: "feishu_conversation_membership_unavailable",
      platformStage: "conversation_membership",
      platformCode: 99,
    });
  });
});

describe("Feishu project live projection", () => {
  it("maps Host invalidation hints only into the dedicated Feishu cache", () => {
    const relayProjectRef = createRelayProjectRef();
    const roundId = createClarificationRoundRef();
    const invalidated: readonly unknown[][] = [];
    const queryClient = {
      invalidateQueries: (filters: { queryKey?: readonly unknown[] }) => {
        (invalidated as unknown[][]).push(
          filters.queryKey === undefined ? [] : [...filters.queryKey],
        );
        return Promise.resolve();
      },
    } as unknown as QueryClient;

    invalidateFeishuProjectQueries(queryClient, relayProjectRef, [
      { kind: "scratchpad" },
      { kind: "clarification", round_id: roundId },
      { kind: "viewer", path: "docs/reference/files/brief.md" },
      { kind: "messages", scope: "main_chat" },
      { kind: "artifacts" },
    ]);

    expect(invalidated).toEqual([
      ["feishu-project", relayProjectRef, "completed-result"],
      [...feishuProjectQueryKeys.scratchpad(relayProjectRef)],
      [...feishuProjectQueryKeys.activeClarification(relayProjectRef)],
      [...feishuProjectQueryKeys.clarificationMessages(relayProjectRef, roundId)],
      [...feishuProjectQueryKeys.referenceFiles(relayProjectRef)],
      [...feishuProjectQueryKeys.viewerFiles(relayProjectRef)],
      [...feishuProjectQueryKeys.artifacts(relayProjectRef)],
      [...feishuProjectQueryKeys.timeline(relayProjectRef)],
    ]);
  });

  it("invalidates the Feishu root on replay miss without opening Standalone state", () => {
    const relayProjectRef = createRelayProjectRef();
    const invalidated: readonly unknown[][] = [];
    const queryClient = {
      invalidateQueries: (filters: { queryKey?: readonly unknown[] }) => {
        (invalidated as unknown[][]).push(
          filters.queryKey === undefined ? [] : [...filters.queryKey],
        );
        return Promise.resolve();
      },
    } as unknown as QueryClient;

    invalidateFeishuProjectRoot(queryClient, relayProjectRef);

    expect(invalidated).toEqual([[...feishuProjectQueryKeys.root(relayProjectRef)]]);
  });

  it("runs focus fallback only for a disconnected stream at the bounded interval", () => {
    expect(
      shouldRunFeishuFocusFallback({
        streamStatus: "open",
        nowMs: 60_000,
        lastRefreshAtMs: 0,
      }),
    ).toBe(false);
    expect(
      shouldRunFeishuFocusFallback({
        streamStatus: "reconnecting",
        nowMs: 29_999,
        lastRefreshAtMs: 0,
      }),
    ).toBe(false);
    expect(
      shouldRunFeishuFocusFallback({
        streamStatus: "stale",
        nowMs: 30_000,
        lastRefreshAtMs: 0,
      }),
    ).toBe(true);
  });
});
