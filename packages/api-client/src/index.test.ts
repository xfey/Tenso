import {
  createApprovalRequestId,
  createClarificationRoundRef,
  createIdempotencyKey,
  createMessageId,
  createRelayProjectRef,
  createRelayUploadRef,
  createRunResultId,
  createTaskId,
  relayProjectRouteSegment,
} from "@tutti/shared/ids";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TuttiApiError,
  connectRelayEvents,
  connectWorkspaceEvents,
  consumeFeishuBrowserHandoff,
  createCommandEnvelope,
  createFeishuBrowserHandoff,
  createFeishuProjectClient,
  createFeishuProjectReadClient,
  createHostProjectApiClientFromRelay,
  bootstrapFeishuPlatformSession,
  bootstrapFeishuDocumentAuthorization,
  exchangeFeishuDocumentAuthorization,
  exchangeFeishuPlatformSession,
  feishuProjectPath,
  getFeishuHostBootstrap,
  createLocalConsoleApiClient,
  createRelayApiClient,
  hostProjectApiPath,
  isCommandReplayMismatch,
  relayUrl,
  projectOpenPath,
  requestJson,
  workspacePath,
  type EventSourceLike,
  type EventSourceMessageEvent,
  type TuttiApiFetch,
  type TuttiApiRequestInit,
  type RelaySseEvent,
  type WorkspaceEventsClientError,
  type WorkspaceSseEvent,
} from "./index.js";

type RecordedRequest = {
  url: string;
  init?: TuttiApiRequestInit;
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function recordingFetch(
  responseBody: unknown,
  status = 200,
): {
  requests: RecordedRequest[];
  fetch: TuttiApiFetch;
} {
  const requests: RecordedRequest[] = [];
  const fetch: TuttiApiFetch = (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    requests.push({ url, ...(init === undefined ? {} : { init }) });
    return Promise.resolve(jsonResponse(responseBody, status));
  };

  return { requests, fetch };
}

function requestBody(request: RecordedRequest): unknown {
  if (typeof request.init?.body !== "string") {
    throw new Error("Expected JSON request body");
  }

  return JSON.parse(request.init.body) as unknown;
}

class FakeEventSource implements EventSourceLike {
  static instances: FakeEventSource[] = [];

  readonly listeners = new Map<string, Set<(event: EventSourceMessageEvent) => void>>();
  readonly init: { withCredentials?: boolean } | undefined;
  onopen: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closed = false;

  constructor(
    readonly url: string,
    eventSourceInitDict?: { withCredentials?: boolean },
  ) {
    this.init = eventSourceInitDict;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: EventSourceMessageEvent) => void): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (event: EventSourceMessageEvent) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.onopen?.({});
  }

  fail(error: unknown = {}): void {
    this.onerror?.(error);
  }

  dispatch(type: string, event: WorkspaceSseEvent | RelaySseEvent): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ type, data: JSON.stringify(event), lastEventId: event.event_id });
    }
  }
}

afterEach(() => {
  FakeEventSource.instances = [];
  vi.useRealTimers();
});

describe("api-client URL and command helpers", () => {
  it("builds Relay and Host project-scoped paths without mixing namespaces", () => {
    const relayProjectRef = createRelayProjectRef();
    const routeSegment = relayProjectRouteSegment(relayProjectRef);

    expect(relayUrl("http://127.0.0.1:4370", "/api/v1/me")).toBe("http://127.0.0.1:4370/api/v1/me");
    expect(workspacePath(relayProjectRef)).toBe(`/projects/${routeSegment}/workspace`);
    expect(projectOpenPath(relayProjectRef)).toBe(`/projects?open=${routeSegment}`);
    expect(feishuProjectPath(relayProjectRef)).toBe(`/feishu?project=${routeSegment}`);
    expect(hostProjectApiPath(relayProjectRef, "/bootstrap")).toBe(
      `/projects/${relayProjectRef}/host/api/v1/bootstrap`,
    );
  });

  it("creates command envelopes with generated or explicit ids", () => {
    const commandId = createIdempotencyKey();
    const generated = createCommandEnvelope(
      { email: "ada@example.test" },
      () => new Date("2026-05-13T00:00:00.000Z"),
    );
    const explicit = createCommandEnvelope(
      { body: "hello" },
      { commandId, issuedAt: "2026-05-13T00:00:01.000Z" },
    );

    expect(generated).toMatchObject({
      issued_at: "2026-05-13T00:00:00.000Z",
      payload: { email: "ada@example.test" },
    });
    expect(generated.command_id).toMatch(/^idem_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
    expect(explicit).toEqual({
      command_id: commandId,
      issued_at: "2026-05-13T00:00:01.000Z",
      payload: { body: "hello" },
    });
  });

  it("uses the dedicated Feishu platform session and Host bootstrap namespaces", async () => {
    const relayProjectRef = createRelayProjectRef();
    const { requests, fetch } = recordingFetch({ ok: true });
    const options = { relayBaseUrl: "https://tenso.work", fetch };
    const diagnostics = {
      diagnosticId: `fdiag_${"a".repeat(32)}`,
      webRelease: "e3-diagnostics-1",
    };

    await bootstrapFeishuPlatformSession(options, relayProjectRef, { diagnostics });
    await exchangeFeishuPlatformSession(
      options,
      {
        relayProjectRef,
        state: "s".repeat(43),
        authorizationCode: "authorization-code",
      },
      { diagnostics },
    );
    await bootstrapFeishuDocumentAuthorization(options, relayProjectRef, { diagnostics });
    await exchangeFeishuDocumentAuthorization(
      options,
      {
        relayProjectRef,
        state: "d".repeat(43),
        authorizationCode: "document-authorization-code",
      },
      { diagnostics },
    );
    await createFeishuBrowserHandoff(options, relayProjectRef, { diagnostics });
    await consumeFeishuBrowserHandoff(
      options,
      { relayProjectRef, handoffToken: "h".repeat(43) },
      { diagnostics },
    );
    await getFeishuHostBootstrap(options, relayProjectRef, { diagnostics });

    expect(requests.map((request) => request.url)).toEqual([
      "https://tenso.work/api/v1/platform-sessions/feishu/bootstrap",
      "https://tenso.work/api/v1/platform-sessions/feishu/exchange",
      `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/document-authorizations/bootstrap`,
      `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/document-authorizations/exchange`,
      `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/browser-handoffs`,
      "https://tenso.work/api/v1/platform-sessions/feishu/browser-handoffs/consume",
      `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/host/api/v1/bootstrap`,
    ]);
    expect(requestBody(requests[0] as RecordedRequest)).toEqual({
      relay_project_ref: relayProjectRef,
    });
    expect(requestBody(requests[1] as RecordedRequest)).toEqual({
      relay_project_ref: relayProjectRef,
      state: "s".repeat(43),
      authorization_code: "authorization-code",
    });
    expect(requestBody(requests[3] as RecordedRequest)).toEqual({
      state: "d".repeat(43),
      authorization_code: "document-authorization-code",
    });
    expect(requestBody(requests[5] as RecordedRequest)).toEqual({
      relay_project_ref: relayProjectRef,
      handoff_token: "h".repeat(43),
    });
    expect(requests.every((request) => request.init?.credentials === "include")).toBe(true);
    expect(
      requests.every(
        (request) =>
          (request.init?.headers as Record<string, string>)["x-tutti-feishu-diagnostic-id"] ===
            diagnostics.diagnosticId &&
          (request.init?.headers as Record<string, string>)["x-tutti-feishu-web-release"] ===
            diagnostics.webRelease,
      ),
    ).toBe(true);
  });

  it("exposes only bounded Feishu Project and Work reads through the narrow client", async () => {
    const relayProjectRef = createRelayProjectRef();
    const taskId = createTaskId();
    const { requests, fetch } = recordingFetch({ ok: true });
    const client = createFeishuProjectReadClient(
      { relayBaseUrl: "https://tenso.work", fetch },
      relayProjectRef,
    );
    const eventsBase = `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/host/api/v1/events`;

    expect(client.eventsUrl()).toBe(eventsBase);
    expect(client.eventsUrl({ after: "cursor / next" })).toBe(
      `${eventsBase}?after=cursor+%2F+next`,
    );
    const eventsConnection = client.connectEvents({
      after: "cursor / next",
      eventSource: FakeEventSource,
    });
    expect(FakeEventSource.instances[0]?.url).toBe(`${eventsBase}?after=cursor+%2F+next`);
    expect(FakeEventSource.instances[0]?.init).toEqual({ withCredentials: true });
    eventsConnection.close();
    expect(FakeEventSource.instances[0]?.closed).toBe(true);

    await client.getScratchpad();
    await client.getWorklist();
    await client.getExecutionStatus();
    await client.getArtifacts();
    await client.getReferenceFiles();
    await client.getViewerFile({ path: "docs/reference/files/brief.md" });
    await client.getTaskDetail(taskId);
    await client.getTaskRunResults(taskId, { limit: 5 });
    expect(
      client.viewerAssetUrl({
        path: "docs/reference/images/mockup.jpg",
        variant: "preview",
        v: "blob_fixture",
      }),
    ).toBe(
      `${eventsBase.replace(/\/events$/u, "/viewer/assets")}?path=docs%2Freference%2Fimages%2Fmockup.jpg&variant=preview&v=blob_fixture`,
    );

    const base = `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/host/api/v1`;
    expect(requests.map((request) => request.url)).toEqual([
      `${base}/scratchpad`,
      `${base}/worklist`,
      `${base}/execution-status`,
      `${base}/artifacts`,
      `${base}/references/files`,
      `${base}/viewer/files?path=docs%2Freference%2Ffiles%2Fbrief.md`,
      `${base}/tasks/${taskId}/detail`,
      `${base}/tasks/${taskId}/run-results?limit=5`,
    ]);
    expect(requests.every((request) => request.init?.credentials === "include")).toBe(true);
    expect(() => client.getTaskRunResults(taskId, { limit: 11 })).toThrow(RangeError);
  });

  it("uses three exact supporting read paths with diagnostics and cancellation", async () => {
    const relayProjectRef = createRelayProjectRef();
    const { requests, fetch } = recordingFetch({ ok: true });
    const client = createFeishuProjectClient(
      { relayBaseUrl: "https://tenso.work", fetch },
      relayProjectRef,
    );
    const controller = new AbortController();
    const request = {
      signal: controller.signal,
      diagnostics: {
        diagnosticId: `fdiag_${"b".repeat(32)}`,
        webRelease: "s1-reads-test",
      },
    };
    await client.getSkills(request);
    await client.getSkill("guide", request);
    await client.getProjectTimeline(request);
    const base = `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/host/api/v1`;
    expect(requests.map(({ url }) => url)).toEqual([
      `${base}/skills`,
      `${base}/skills/guide`,
      `${base}/project-timeline`,
    ]);
    for (const { init } of requests) {
      expect(init).toMatchObject({
        method: "GET",
        credentials: "include",
        headers: {
          "x-tutti-feishu-diagnostic-id": request.diagnostics.diagnosticId,
          "x-tutti-feishu-web-release": request.diagnostics.webRelease,
        },
      });
      expect(init?.signal).toBe(controller.signal);
      expect(init?.body).toBeUndefined();
    }
    await client.getSkill("bad/name?mode=full");
    expect(requests[3]?.url).toBe(`${base}/skills/bad%2Fname%3Fmode%3Dfull`);
    expect(client).not.toHaveProperty("getProjectDocs");
    expect(client).not.toHaveProperty("getProjectDoc");
    for (const name of ["importSkill", "deleteSkill", "initProjectDocs", "syncProjectDocs"]) {
      expect(client).not.toHaveProperty(name);
    }
  });

  it("preserves supporting read budget and old Host errors", async () => {
    for (const [status, code, reason] of [
      [413, "skill_read_limit_exceeded", undefined],
      [409, "conflict", "host_read_surfaces_unsupported"],
    ] as const) {
      const { fetch } = recordingFetch(
        {
          error: {
            code,
            message: "Read unavailable",
            retryable: false,
            ...(reason === undefined ? {} : { details: { reason_code: reason } }),
          },
        },
        status,
      );
      const client = createFeishuProjectReadClient(
        { relayBaseUrl: "https://tenso.work", fetch },
        createRelayProjectRef(),
      );
      await expect(client.getSkill("guide")).rejects.toMatchObject({
        statusCode: status,
        code,
        ...(reason === undefined ? {} : { details: { reason_code: reason } }),
      });
    }
  });

  it.each([200, 404])(
    "classifies invalid JSON supporting reads at HTTP %s without exposing response content",
    async (status) => {
      const fetch: TuttiApiFetch = () =>
        Promise.resolve(new Response("<html>private stale shell</html>", { status }));
      const client = createFeishuProjectReadClient(
        { relayBaseUrl: "https://tenso.work", fetch },
        createRelayProjectRef(),
      );
      for (const read of [
        () => client.getSkills(),
        () => client.getSkill("guide"),
        () => client.getProjectTimeline(),
      ]) {
        await expect(read()).rejects.toMatchObject({
          statusCode: status,
          code: "response_parse_error",
          details: { reason_code: "invalid_json_response" },
        });
        await expect(read()).rejects.not.toThrow("private stale shell");
      }
    },
  );

  it("accepts the bodyless Feishu Artifact viewer lease response", async () => {
    const relayProjectRef = createRelayProjectRef();
    const requests: RecordedRequest[] = [];
    const fetch: TuttiApiFetch = (input, init) => {
      requests.push({
        url: typeof input === "string" ? input : input.toString(),
        ...(init === undefined ? {} : { init }),
      });
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    const client = createFeishuProjectReadClient(
      { relayBaseUrl: "https://tenso.work", fetch },
      relayProjectRef,
    );

    await expect(client.renewArtifactPreviewLease()).resolves.toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/host/api/v1/artifacts/preview/lease`,
    );
    expect(requests[0]?.init?.method).toBe("POST");
    expect(requests[0]?.init?.body).toBeUndefined();
  });

  it("uses exact Feishu command paths and preserves command envelopes", async () => {
    const relayProjectRef = createRelayProjectRef();
    const taskId = createTaskId();
    const roundId = createClarificationRoundRef();
    const approvalId = createApprovalRequestId();
    const { requests, fetch } = recordingFetch({
      command_id: createIdempotencyKey(),
      disposition: { kind: "accepted" },
    });
    const client = createFeishuProjectClient(
      { relayBaseUrl: "https://tenso.work", fetch },
      relayProjectRef,
    );
    const command = () => ({
      commandId: createIdempotencyKey(),
      issuedAt: "2026-08-31T10:00:00.000Z",
    });

    await client.getActiveClarification();
    await client.getClarificationRoundMessages(roundId);
    await client.sendClarificationRoundMessage(
      roundId,
      { body: "Use the launch environment." },
      command(),
    );
    await client.submitClarificationRound(roundId, {}, command());
    await client.getActiveApproval();
    await client.issueArtifactPreviewSession({}, command());
    await client.decideApproval(approvalId, { decision_id: "allow-once" }, command());
    await client.submitWorklist(
      { expected_scratchpad_updated_at: "2026-08-31T09:59:00.000Z" },
      command(),
    );
    await client.retryTask(
      taskId,
      { expected_latest_run_result_id: createRunResultId() },
      command(),
    );
    await client.retryReferenceSummary("docs/reference/brief.txt", command());

    const base = `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/host/api/v1`;
    expect(requests.map((request) => request.url)).toEqual([
      `${base}/clarifications/active`,
      `${base}/clarifications/rounds/${roundId}/messages`,
      `${base}/clarifications/rounds/${roundId}/messages`,
      `${base}/clarifications/rounds/${roundId}/submit`,
      `${base}/approvals/active`,
      `https://tenso.work/api/v1/platform-sessions/feishu/projects/${relayProjectRef}/artifacts/preview-session`,
      `${base}/approvals/${approvalId}/decide`,
      `${base}/worklist/submit`,
      `${base}/tasks/${taskId}/retry`,
      `${base}/references/summaries/refresh`,
    ]);
    expect(requests.map((request) => request.init?.method ?? "GET")).toEqual([
      "GET",
      "GET",
      "POST",
      "POST",
      "GET",
      "POST",
      "POST",
      "POST",
      "POST",
      "POST",
    ]);
    expect(requestBody(requests[2] as RecordedRequest)).toMatchObject({
      issued_at: "2026-08-31T10:00:00.000Z",
      payload: { body: "Use the launch environment." },
    });
    expect(requestBody(requests[5] as RecordedRequest)).toMatchObject({ payload: {} });
    expect(requestBody(requests[6] as RecordedRequest)).toMatchObject({
      payload: { decision_id: "allow-once" },
    });
    expect(requestBody(requests[7] as RecordedRequest)).toMatchObject({
      payload: { expected_scratchpad_updated_at: "2026-08-31T09:59:00.000Z" },
    });
  });
});

describe("api-client HTTP and command handling", () => {
  it("queries Chat status by message identity without replaying the original command", async () => {
    const relayProjectRef = createRelayProjectRef();
    const messageId = createMessageId();
    const projection = {
      operation: { kind: "chat_answer", ref: messageId },
      status: "queued",
      phase: "queue",
      revision: 1,
      created_at: "2026-09-17T00:00:00.000Z",
      updated_at: "2026-09-17T00:00:00.000Z",
    };
    const { requests, fetch } = recordingFetch(projection);
    const host = createHostProjectApiClientFromRelay({
      relayBaseUrl: "https://tutti.test",
      relayProjectRef,
      fetch,
    });
    expect(await host.getChatRequestStatus(messageId)).toEqual(projection);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      `https://tutti.test/projects/${relayProjectRef}/host/api/v1/chat-requests/${messageId}`,
    );
    expect(requests[0]?.init?.method).toBe("GET");
    expect(requests[0]?.init?.body).toBeUndefined();

    const unavailable = recordingFetch(
      { error: { code: "not_found", message: "Not found", retryable: false } },
      404,
    );
    const legacy = createHostProjectApiClientFromRelay({
      relayBaseUrl: "https://tutti.test",
      relayProjectRef,
      fetch: unavailable.fetch,
    });
    await expect(legacy.getChatRequestStatus(messageId)).rejects.toMatchObject({ statusCode: 404 });
    expect(unavailable.requests).toHaveLength(1);
  });

  it("discovers and updates the Host project default model through dedicated endpoints", async () => {
    const relayProjectRef = createRelayProjectRef();
    const commandId = createIdempotencyKey();
    const { requests, fetch } = recordingFetch({
      command_id: commandId,
      disposition: { kind: "updated" },
    });
    const host = createHostProjectApiClientFromRelay({
      relayBaseUrl: "http://127.0.0.1:4370",
      relayProjectRef,
      fetch,
    });

    await host.getProviderModels();
    await host.updateProviderDefaultModel(
      { default_model: "model-new", expected_default_model: "model-old" },
      { commandId, issuedAt: "2026-08-17T00:00:00.000Z" },
    );

    expect(requests.map((request) => request.url)).toEqual([
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/provider/models`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/provider/default-model`,
    ]);
    expect(requests[1]?.init?.method).toBe("POST");
    expect(requestBody(requests[1] as RecordedRequest)).toEqual({
      command_id: commandId,
      issued_at: "2026-08-17T00:00:00.000Z",
      payload: {
        default_model: "model-new",
        expected_default_model: "model-old",
      },
    });
  });

  it("keeps Local Console session cookies and sends context on every authenticated request", async () => {
    const { requests, fetch } = recordingFetch({ projects: [] });
    const client = createLocalConsoleApiClient({
      baseUrl: "http://127.0.0.1:4399",
      csrfToken: () => "csrf-token",
      contextToken: () => "context-token",
      fetch,
    });

    await client.getProjects();
    await client.getFeishuSetup("prj_example/unsafe");
    await client.heartbeat();
    await client.openProject("prj_example");
    await client.stopProject("prj_example");
    await client.launchProject({
      workspace_path: "/workspace/site",
      project: {
        display_name: "Website MVP",
        description: "A small website.",
      },
      provider: {
        base_url: "https://provider.example/v1",
        api_key: "local-secret",
        model: "model-a",
      },
    });

    expect(requests[0]?.init).toMatchObject({ credentials: "include" });
    expect(requests[0]?.init?.headers).toMatchObject({
      "x-local-console-context": "context-token",
    });
    expect(requests[0]?.init?.headers).not.toHaveProperty("x-local-console-csrf");
    expect(requests[1]?.url).toContain("/projects/prj_example%2Funsafe/feishu-setup");
    expect(requests[1]?.init?.headers).not.toHaveProperty("x-local-console-csrf");
    expect(requests[2]?.url).toContain("/heartbeat");
    expect(requests[3]?.url).toContain("/projects/prj_example/open");
    expect(requests[3]?.init).toMatchObject({ credentials: "include", method: "POST" });
    expect(requests[3]?.init?.headers).toMatchObject({
      "x-local-console-csrf": "csrf-token",
      "x-local-console-context": "context-token",
    });
    expect(requests[4]?.url).toContain("/projects/prj_example/stop");
    expect(requests[5]?.url).toContain("/projects/launch");
    expect(JSON.parse(String(requests[5]?.init?.body))).toEqual({
      workspace_path: "/workspace/site",
      project: {
        display_name: "Website MVP",
        description: "A small website.",
      },
      provider: {
        base_url: "https://provider.example/v1",
        api_key: "local-secret",
        model: "model-a",
      },
    });
  });

  it("sends custom endpoint credentials only in the authenticated native Console body", async () => {
    const { requests, fetch } = recordingFetch({ status: "configured", restart: "not_needed" });
    const client = createLocalConsoleApiClient({
      baseUrl: "http://127.0.0.1:4399",
      csrfToken: () => "csrf",
      contextToken: () => "context",
      fetch,
    });
    const input = {
      base_url: "https://model.example/v1",
      api_key: "private-key-fixture",
      model: "test-model",
    };
    expect(await client.switchToCustomEndpoint("prj_example", input)).toEqual({
      status: "configured",
      restart: "not_needed",
    });
    expect(requests[0]).toMatchObject({
      url: "http://127.0.0.1:4399/local-console/v1/projects/prj_example/custom-endpoint",
      init: { method: "POST", credentials: "include" },
    });
    expect(requests[0]?.init?.headers).toMatchObject({
      "x-local-console-csrf": "csrf",
      "x-local-console-context": "context",
    });
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual(input);
    expect(requests[0]?.url).not.toContain(input.api_key);
    expect(JSON.stringify(requests[0]?.init?.headers)).not.toContain(input.api_key);
  });

  it("creates Local Console account continuations as bodyless CSRF-protected mutations", async () => {
    const { requests, fetch } = recordingFetch({
      access_token: "account-continuation-token",
      expires_at: "2026-08-17T00:15:00.000Z",
    });
    const client = createLocalConsoleApiClient({
      baseUrl: "http://127.0.0.1:4399",
      csrfToken: () => "csrf-token",
      contextToken: () => "context-token",
      fetch,
    });

    await client.createAccountContinuation();

    expect(requests[0]).toMatchObject({
      url: "http://127.0.0.1:4399/local-console/v1/account-continuations",
      init: { credentials: "include", method: "POST" },
    });
    expect(requests[0]?.init?.headers).toMatchObject({
      "x-local-console-context": "context-token",
      "x-local-console-csrf": "csrf-token",
    });
    expect(requests[0]?.init?.body).toBeUndefined();
  });

  it("returns the bounded account display label through Local Console session exchange", async () => {
    const { requests, fetch } = recordingFetch({
      csrf_token: "csrf-token",
      context_token: "context-token",
      expires_at: "2026-08-17T12:00:00.000Z",
    });
    const client = createLocalConsoleApiClient({
      baseUrl: "http://127.0.0.1:4399",
      fetch,
    });

    await client.exchangeSession("account-continuation-token", "Ada");

    expect(requests[0]).toMatchObject({
      url: "http://127.0.0.1:4399/local-console/v1/session",
      init: { credentials: "include", method: "POST" },
    });
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      access_token: "account-continuation-token",
      account_display_name: "Ada",
    });
  });

  it("keeps package update target selection server-owned", async () => {
    const { requests, fetch } = recordingFetch({
      current_version: "0.1.61",
      latest_version: "0.1.62",
      status: "ready",
      can_update: true,
    });
    const client = createLocalConsoleApiClient({
      baseUrl: "http://127.0.0.1:4399",
      csrfToken: () => "csrf-token",
      contextToken: () => "context-token",
      fetch,
    });

    await client.getPackageUpdate({ refresh: true });
    await client.startPackageUpdate();

    expect(requests[0]?.url).toBe(
      "http://127.0.0.1:4399/local-console/v1/package-update?refresh=true",
    );
    expect(requests[0]?.init?.headers).not.toHaveProperty("x-local-console-csrf");
    expect(requests[1]).toMatchObject({
      url: "http://127.0.0.1:4399/local-console/v1/package-update",
      init: { method: "POST" },
    });
    expect(requests[1]?.init?.headers).toMatchObject({
      "x-local-console-context": "context-token",
      "x-local-console-csrf": "csrf-token",
    });
    expect(requests[1]?.init?.body).toBeUndefined();
  });

  it("strips browser-provided identity headers before issuing requests", async () => {
    const { requests, fetch } = recordingFetch({
      account: {
        account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        email: "ada@example.test",
        display_name: "Ada",
        profile_complete: true,
        avatar: { kind: "initials", initials: "AD", color: "green" },
      },
      account_session: {
        account_session_ref: "relay_account_session_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        created_at: "2026-05-13T00:00:00.000Z",
        transport: "http_only_cookie",
      },
    });
    const client = createRelayApiClient({
      baseUrl: "http://127.0.0.1:4370",
      fetch,
      headers: {
        "x-tutti-account": "spoofed",
        "x-tutti-feishu-diagnostic-id": "cookie=secret",
        "x-tutti-feishu-web-release": "invalid release",
        "x-forwarded-user": "spoofed",
        "x-app-trace": "kept",
      },
    });

    await client.getMe();

    expect(requests).toHaveLength(1);
    expect(requests[0]?.init?.headers).toMatchObject({
      accept: "application/json",
      "x-app-trace": "kept",
    });
    expect(requests[0]?.init?.headers).not.toHaveProperty("x-tutti-account");
    expect(requests[0]?.init?.headers).not.toHaveProperty("x-forwarded-user");
    expect(requests[0]?.init?.headers).not.toHaveProperty("x-tutti-feishu-diagnostic-id");
    expect(requests[0]?.init?.headers).not.toHaveProperty("x-tutti-feishu-web-release");
  });

  it("classifies empty, invalid JSON, and unexpected JSON Feishu responses", async () => {
    const relayProjectRef = createRelayProjectRef();
    const emptyFetch: TuttiApiFetch = () => Promise.resolve(new Response("", { status: 200 }));
    const invalidFetch: TuttiApiFetch = () =>
      Promise.resolve(new Response("<html>stale shell</html>", { status: 200 }));
    const scalarFetch: TuttiApiFetch = () =>
      Promise.resolve(new Response(JSON.stringify("wrong"), { status: 200 }));

    await expect(
      bootstrapFeishuPlatformSession(
        { relayBaseUrl: "https://tenso.work", fetch: emptyFetch },
        relayProjectRef,
      ),
    ).rejects.toMatchObject({ code: "response_parse_error", statusCode: 200 });
    await expect(
      bootstrapFeishuPlatformSession(
        { relayBaseUrl: "https://tenso.work", fetch: invalidFetch },
        relayProjectRef,
      ),
    ).rejects.toMatchObject({ code: "response_parse_error", statusCode: 200 });
    await expect(
      bootstrapFeishuPlatformSession(
        { relayBaseUrl: "https://tenso.work", fetch: scalarFetch },
        relayProjectRef,
      ),
    ).rejects.toMatchObject({ code: "unexpected_type_error", statusCode: 200 });
  });

  it("reads Relay join bootstrap from a JSON-specific URL variant", async () => {
    const { requests, fetch } = recordingFetch({
      token_state: "valid",
      relay_project: {
        relay_project_ref: createRelayProjectRef(),
        display_name: "Project",
        host_status: "online",
      },
      next: { kind: "login_required" },
    });
    const client = createRelayApiClient({ baseUrl: "https://tenso.work", fetch });

    await client.getJoinEntry("visible-token");

    expect(requests[0]?.url).toBe("https://tenso.work/join/visible-token?format=json");
    expect(requests[0]?.init?.headers).toMatchObject({
      accept: "application/json",
    });
  });

  it("creates and reads a Relay desktop entry continuation", async () => {
    const continuationRef = "relay_desktop_entry_continuation_01K6NW6J2J9VEJ2FDE9YFSJZ9A" as const;
    const { requests, fetch } = recordingFetch({
      continuation_ref: continuationRef,
      status: "pending",
      expires_at: "2026-08-17T00:02:00.000Z",
    });
    const relay = createRelayApiClient({ baseUrl: "https://tenso.work", fetch });
    const createAbort = new AbortController();
    const readAbort = new AbortController();

    await relay.createDesktopEntryContinuation({ signal: createAbort.signal });
    await relay.getDesktopEntryContinuation(continuationRef, { signal: readAbort.signal });

    expect(requests[0]?.url).toBe("https://tenso.work/api/v1/desktop-entry-continuations");
    expect(requests[0]?.init?.method).toBe("POST");
    expect(requests[0]?.init?.body).toBeUndefined();
    expect(requests[0]?.init?.signal).toBe(createAbort.signal);
    expect(requests[1]?.url).toBe(
      `https://tenso.work/api/v1/desktop-entry-continuations/${continuationRef}`,
    );
    expect(requests[1]?.init?.method).toBe("GET");
    expect(requests[1]?.init?.signal).toBe(readAbort.signal);
  });

  it("registers a Local Console account handoff without command metadata", async () => {
    const { requests, fetch } = recordingFetch({
      expires_at: "2026-08-26T00:10:00.000Z",
      visibility: "hash_only",
    });
    const relay = createRelayApiClient({ baseUrl: "https://tenso.work", fetch });

    await relay.registerLocalConsoleAccountHandoff("a".repeat(43));

    expect(requests[0]?.url).toBe("https://tenso.work/api/v1/local-console/account-handoffs");
    expect(requests[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      handoff_token: "a".repeat(43),
    });
    await relay.registerLocalConsoleAccountHandoff("b".repeat(43), true);
    expect(requestBody(requests[1]!)).toEqual({
      handoff_token: "b".repeat(43),
      setup_access: true,
    });
  });

  it("confirms Console setup with policy and CSRF, never a browser-supplied account token", async () => {
    const { requests, fetch } = recordingFetch({});
    const client = createLocalConsoleApiClient({
      baseUrl: "http://127.0.0.1:4399",
      fetch,
      csrfToken: () => "csrf_fixture",
    });
    const request = createIdempotencyKey();
    await client.authorizeManagedProject(request);
    expect(requests[0]?.url).toBe(
      "http://127.0.0.1:4399/local-console/v1/managed-projects/authorize",
    );
    expect(requestBody(requests[0]!)).toEqual({
      request_ref: request,
      trial_consent: "trial-project-v1",
    });
    expect(requests[0]?.init?.headers).toMatchObject({ "x-local-console-csrf": "csrf_fixture" });
  });

  it("posts Relay and Host commands in shared command envelopes", async () => {
    const relayProjectRef = createRelayProjectRef();
    const commandId = createIdempotencyKey();
    const uploadId = createRelayUploadRef();
    const { requests, fetch } = recordingFetch({
      command_id: commandId,
      disposition: { kind: "started" },
      result: {
        upload: {
          upload_id: uploadId,
          relay_project_ref: relayProjectRef,
          purpose: "reference_file",
          file_name: "brief.md",
          size_bytes: 6,
          sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          expires_at: "2026-05-13T00:10:00.000Z",
        },
        put: { method: "PUT", url: "https://uploads.example/brief.md" },
      },
    });
    const relay = createRelayApiClient({ baseUrl: "http://127.0.0.1:4370", fetch });
    const host = createHostProjectApiClientFromRelay({
      relayBaseUrl: "http://127.0.0.1:4370",
      relayProjectRef,
      fetch,
    });

    await relay.startUpload(
      {
        relay_project_ref: relayProjectRef,
        purpose: "reference_file",
        file_name: "brief.md",
        size_bytes: 6,
        sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      },
      { commandId, issuedAt: "2026-05-13T00:00:00.000Z" },
    );
    await host.sendMainChatMessage(
      { body: "hello" },
      { commandId, issuedAt: "2026-05-13T00:00:01.000Z" },
    );
    await host.updateProjectDescription(
      { description: "Shared launch context" },
      { commandId, issuedAt: "2026-05-13T00:00:02.000Z" },
    );

    expect(requests[0]?.url).toBe(
      `http://127.0.0.1:4370/api/v1/projects/${relayProjectRef}/uploads/start`,
    );
    expect(requests[0]?.init?.method).toBe("POST");
    expect(requestBody(requests[0] as RecordedRequest)).toEqual({
      command_id: commandId,
      issued_at: "2026-05-13T00:00:00.000Z",
      payload: {
        relay_project_ref: relayProjectRef,
        purpose: "reference_file",
        file_name: "brief.md",
        size_bytes: 6,
        sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      },
    });
    expect(requests[1]?.url).toBe(
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/messages`,
    );
    expect(requests[1]?.init?.method).toBe("POST");
    expect(requestBody(requests[1] as RecordedRequest)).toEqual({
      command_id: commandId,
      issued_at: "2026-05-13T00:00:01.000Z",
      payload: { body: "hello" },
    });
    expect(requests[2]?.url).toBe(
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/workspace/project-description`,
    );
    expect(requests[2]?.init?.method).toBe("POST");
    expect(requestBody(requests[2] as RecordedRequest)).toEqual({
      command_id: commandId,
      issued_at: "2026-05-13T00:00:02.000Z",
      payload: { description: "Shared launch context" },
    });
  });

  it("issues an isolated Artifact preview session through the Relay API", async () => {
    const relayProjectRef = createRelayProjectRef();
    const commandId = createIdempotencyKey();
    const { requests, fetch } = recordingFetch({
      command_id: commandId,
      disposition: { kind: "issued" },
      result: {
        bootstrap_url:
          "https://opaque.preview.tenso.work/__tutti_preview_bootstrap#token=visible-once",
        expires_at: "2026-07-29T00:05:00.000Z",
      },
    });
    const relay = createRelayApiClient({ baseUrl: "https://tenso.work", fetch });

    const response = await relay.issueArtifactPreviewSession(relayProjectRef, {
      commandId,
      issuedAt: "2026-07-29T00:00:00.000Z",
    });

    expect(response.disposition).toEqual({ kind: "issued" });
    expect(requests[0]?.url).toBe(
      `https://tenso.work/api/v1/projects/${relayProjectRef}/artifacts/preview-session`,
    );
    expect(requestBody(requests[0] as RecordedRequest)).toEqual({
      command_id: commandId,
      issued_at: "2026-07-29T00:00:00.000Z",
      payload: {},
    });
  });

  it("reads the Host project timeline through the Relay project API path", async () => {
    const relayProjectRef = createRelayProjectRef();
    const { requests, fetch } = recordingFetch({
      generated_at: "2026-07-01T00:00:00.000Z",
      usage_overview: {
        total_tokens: 0,
        totals: {
          input_tokens: 0,
          cached_input_tokens: 0,
          output_tokens: 0,
          reasoning_output_tokens: 0,
          total_tokens: 0,
          event_count: 0,
        },
        by_source: [],
        by_model: [],
        recent_windows: {
          today: {
            input_tokens: 0,
            cached_input_tokens: 0,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: 0,
            event_count: 0,
          },
          last_7_days: {
            input_tokens: 0,
            cached_input_tokens: 0,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: 0,
            event_count: 0,
          },
          last_30_days: {
            input_tokens: 0,
            cached_input_tokens: 0,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: 0,
            event_count: 0,
          },
        },
      },
      items: [],
    });
    const host = createHostProjectApiClientFromRelay({
      relayBaseUrl: "http://127.0.0.1:4370",
      relayProjectRef,
      fetch,
    });

    const timeline = await host.getProjectTimeline();

    expect(timeline.items).toEqual([]);
    expect(requests[0]?.url).toBe(
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/project-timeline`,
    );
  });

  it("posts Phase 5 Host workflow, approval, and clarification commands", async () => {
    const relayProjectRef = createRelayProjectRef();
    const commandId = createIdempotencyKey();
    const taskId = createTaskId();
    const runResultId = createRunResultId();
    const { requests, fetch } = recordingFetch({
      command_id: commandId,
      disposition: { kind: "accepted" },
    });
    const host = createHostProjectApiClientFromRelay({
      relayBaseUrl: "http://127.0.0.1:4370",
      relayProjectRef,
      fetch,
    });

    await host.submitWorklist(
      { expected_scratchpad_updated_at: "2026-05-13T00:00:00.000Z" },
      { commandId, issuedAt: "2026-05-13T00:00:01.000Z" },
    );
    await host.getActiveApproval();
    await host.decideApproval(
      "approval_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      { decision_id: "allow_once" },
      { commandId, issuedAt: "2026-05-13T00:00:01.500Z" },
    );
    await host.sendClarificationRoundMessage(
      "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      { body: "Use Procedure Core." },
      { commandId, issuedAt: "2026-05-13T00:00:02.000Z" },
    );
    await host.submitClarificationRound(
      "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      {},
      { commandId, issuedAt: "2026-05-13T00:00:03.000Z" },
    );
    await host.runSchedulerNow({}, { commandId, issuedAt: "2026-05-13T00:00:04.000Z" });
    await host.retryTask(
      taskId,
      { expected_latest_run_result_id: runResultId },
      { commandId, issuedAt: "2026-05-13T00:00:05.000Z" },
    );

    expect(requests.map((request) => request.url)).toEqual([
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/worklist/submit`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/approvals/active`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/approvals/approval_01ARZ3NDEKTSV4RRFFQ69G5FAV/decide`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/clarifications/rounds/clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV/messages`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/clarifications/rounds/clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV/submit`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/scheduler/run-now`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/tasks/${taskId}/retry`,
    ]);
    expect(requestBody(requests[0] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: { expected_scratchpad_updated_at: "2026-05-13T00:00:00.000Z" },
    });
    expect(requestBody(requests[2] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: { decision_id: "allow_once" },
    });
    expect(requestBody(requests[3] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: { body: "Use Procedure Core." },
    });
    expect(requestBody(requests[5] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: {},
    });
    expect(requestBody(requests[6] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: { expected_latest_run_result_id: runResultId },
    });
  });

  it("calls Phase 6 viewer and reference file Host endpoints", async () => {
    const relayProjectRef = createRelayProjectRef();
    const commandId = createIdempotencyKey();
    const uploadId = createRelayUploadRef();
    const { requests, fetch } = recordingFetch({
      snapshot: {
        source: "mainline",
        branch: "tutti/mainline",
        mainline_clean: true,
        generated_at: "2026-05-20T00:00:00.000Z",
      },
      items: [],
      page: { has_more: false, limit: 200 },
    });
    const host = createHostProjectApiClientFromRelay({
      relayBaseUrl: "http://127.0.0.1:4370",
      relayProjectRef,
      fetch,
    });

    await host.getProjectDocs();
    await host.getProjectDoc("product", { max_bytes: 1024 });
    await host.getViewerTree({ path: "docs", depth: 2, limit: 50 });
    await host.getViewerFile({ path: "docs/reference/brief.md", max_bytes: 4096 });
    expect(
      host.viewerAssetUrl({
        path: "docs/reference/images/mockup.png",
        variant: "thumbnail",
        v: "blob123",
      }),
    ).toBe(
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/assets?path=docs%2Freference%2Fimages%2Fmockup.png&variant=thumbnail&v=blob123`,
    );
    expect(
      host.viewerAssetUrl({
        path: "docs/reference/images/mockup.png",
        variant: "preview",
        v: "blob123",
      }),
    ).toBe(
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/assets?path=docs%2Freference%2Fimages%2Fmockup.png&variant=preview&v=blob123`,
    );
    await host.getReferenceFiles({ include_index: true, limit: 25 });
    await host.uploadReferenceFile(
      {
        upload_id: uploadId,
        file_name: "brief.md",
        size_bytes: 6,
        sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      },
      { commandId, issuedAt: "2026-05-20T00:00:00.000Z" },
    );
    await host.refreshReferenceSummaries(
      { paths: ["docs/reference/files/brief.md"] },
      { commandId, issuedAt: "2026-05-20T00:00:01.000Z" },
    );
    await host.initializeProjectDocs({}, { commandId, issuedAt: "2026-05-20T00:00:02.000Z" });
    await host.contextSync({}, { commandId, issuedAt: "2026-05-20T00:00:03.000Z" });
    await host.contextSync({}, { commandId, issuedAt: "2026-05-20T00:00:04.000Z" });
    await host.getArtifacts();
    await host.renewArtifactPreviewLease();

    expect(requests.map((request) => request.url)).toEqual([
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/project-docs`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/project-docs/product?max_bytes=1024`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/tree?path=docs&depth=2&limit=50`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/files?path=docs%2Freference%2Fbrief.md&max_bytes=4096`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/references/files?include_index=true&limit=25`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/references/files`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/references/summaries/refresh`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/project-docs/init`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/project-docs/context-sync`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/viewer/project-docs/context-sync`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/artifacts`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/artifacts/preview/lease`,
    ]);
    expect(requests[5]?.init?.method).toBe("POST");
    expect(requestBody(requests[5] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: {
        upload_id: uploadId,
        file_name: "brief.md",
        size_bytes: 6,
        sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      },
    });
    expect(requestBody(requests[6] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: { paths: ["docs/reference/files/brief.md"] },
    });
    expect(requestBody(requests[7] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: {},
    });
    expect(requestBody(requests[8] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: {},
    });
    expect(requestBody(requests[9] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: {},
    });
    expect(requests[11]?.init?.method).toBe("POST");
    expect(requests[11]?.init?.body).toBeUndefined();
  });

  it("calls Phase 8 recovery summary Host endpoints", async () => {
    const relayProjectRef = createRelayProjectRef();
    const { requests, fetch } = recordingFetch({
      items: [],
      page: { has_more: false, limit: 50 },
    });
    const host = createHostProjectApiClientFromRelay({
      relayBaseUrl: "http://127.0.0.1:4370",
      relayProjectRef,
      fetch,
    });

    await host.getRecoverySummaries({ limit: 25 });
    await host.getRecoverySummary("recovery_01ARZ3NDEKTSV4RRFFQ69G5FAV");

    expect(requests.map((request) => request.url)).toEqual([
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/recovery-summaries?limit=25`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/recovery-summaries/recovery_01ARZ3NDEKTSV4RRFFQ69G5FAV`,
    ]);
    expect(requests[0]?.init?.method).toBe("GET");
    expect(requests[1]?.init?.method).toBe("GET");
  });

  it("calls Phase 9.1 skill management Host endpoints", async () => {
    const relayProjectRef = createRelayProjectRef();
    const commandId = createIdempotencyKey();
    const uploadId = createRelayUploadRef();
    const { requests, fetch } = recordingFetch({
      command_id: commandId,
      disposition: { kind: "created", skill_name: "read-main-chat" },
      invalidates: [{ kind: "skills" }, { kind: "read_state" }, { kind: "bootstrap" }],
    });
    const host = createHostProjectApiClientFromRelay({
      relayBaseUrl: "http://127.0.0.1:4370",
      relayProjectRef,
      fetch,
    });

    await host.getSkills();
    await host.getSkill("read-main-chat");
    await host.importSkillZip(
      {
        upload_id: uploadId,
        file_name: "read-main-chat.zip",
        size_bytes: 12,
        sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        media_type: "application/zip",
      },
      { commandId, issuedAt: "2026-06-02T00:00:00.000Z" },
    );
    await host.deleteSkill(
      { skill_name: "read-main-chat" },
      { commandId, issuedAt: "2026-06-02T00:00:01.000Z" },
    );

    expect(requests.map((request) => request.url)).toEqual([
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/skills`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/skills/read-main-chat`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/skills/import`,
      `http://127.0.0.1:4370/projects/${relayProjectRef}/host/api/v1/skills/delete`,
    ]);
    expect(requests[0]?.init?.method).toBe("GET");
    expect(requests[1]?.init?.method).toBe("GET");
    expect(requests[2]?.init?.method).toBe("POST");
    expect(requestBody(requests[2] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: {
        upload_id: uploadId,
        file_name: "read-main-chat.zip",
        size_bytes: 12,
        sha256: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        media_type: "application/zip",
      },
    });
    expect(requestBody(requests[3] as RecordedRequest)).toMatchObject({
      command_id: commandId,
      payload: { skill_name: "read-main-chat" },
    });
  });

  it("preserves API error codes and command replay mismatch details", async () => {
    const commandId = createIdempotencyKey();
    const { fetch } = recordingFetch(
      {
        error: {
          code: "command_replay_mismatch",
          message: "Command replay payload mismatch",
          retryable: false,
          details: { command_id: commandId },
        },
      },
      409,
    );

    await expect(
      requestJson({ baseUrl: "http://127.0.0.1:4370", fetch }, "/api/v1/test"),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "command_replay_mismatch",
      retryable: false,
      details: { command_id: commandId },
    });

    try {
      await requestJson({ baseUrl: "http://127.0.0.1:4370", fetch }, "/api/v1/test");
    } catch (error) {
      expect(error).toBeInstanceOf(TuttiApiError);
      expect(isCommandReplayMismatch(error)).toBe(true);
    }
  });
});

describe("workspace EventSource wrapper", () => {
  it("appends the first cursor, parses typed events, and surfaces invalidation hints", () => {
    const events: WorkspaceSseEvent[] = [];
    const invalidations: unknown[] = [];
    let readyCursor: string | undefined;
    const connection = connectWorkspaceEvents({
      url: "/projects/relay_project_01ARZ3NDEKTSV4RRFFQ69G5FAV/host/api/v1/events",
      after: "workspace_sse_cursor_0",
      eventSource: FakeEventSource,
      onEvent: (event) => events.push(event),
      onReady: (event) => {
        readyCursor = event.payload.current_event_cursor;
      },
      onInvalidate: (invalidates) => invalidations.push(invalidates),
    });
    const source = FakeEventSource.instances[0];

    expect(source?.url).toBe(
      "/projects/relay_project_01ARZ3NDEKTSV4RRFFQ69G5FAV/host/api/v1/events?after=workspace_sse_cursor_0",
    );
    expect(source?.init).toEqual({ withCredentials: true });

    source?.open();
    source?.dispatch("connection.ready", {
      event_id: "workspace_sse_cursor_1",
      event_type: "connection.ready",
      occurred_at: "2026-05-13T00:00:00.000Z",
      payload: {
        server_time: "2026-05-13T00:00:00.000Z",
        current_event_cursor: "workspace_sse_cursor_1",
        replay: { status: "replayed", replayed_event_count: 0 },
        retry_after_ms: 3000,
        replay_window: { retention_seconds: 300, max_events: 1000 },
      },
    });
    source?.dispatch("message.created", {
      event_id: "workspace_sse_2",
      event_type: "message.created",
      occurred_at: "2026-05-13T00:00:01.000Z",
      payload: {
        message: {
          id: "message_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          scope: { kind: "main_chat" },
          author: { kind: "human" },
          message_kind: "user_text",
          body: "hello",
          created_at: "2026-05-13T00:00:01.000Z",
        },
      },
      invalidates: [{ kind: "messages", scope: "main_chat" }],
    });

    expect(connection.status()).toBe("open");
    expect(readyCursor).toBe("workspace_sse_cursor_1");
    expect(connection.currentCursor()).toBe("workspace_sse_2");
    expect(events.map((event) => event.event_type)).toEqual([
      "connection.ready",
      "message.created",
    ]);
    expect(invalidations).toEqual([[{ kind: "messages", scope: "main_chat" }]]);

    connection.close();

    expect(connection.status()).toBe("closed");
    expect(source?.closed).toBe(true);
  });

  it("connects to Relay metadata events and surfaces Relay invalidation hints", () => {
    const events: RelaySseEvent[] = [];
    const invalidations: unknown[] = [];
    const connection = connectRelayEvents({
      url: "/api/v1/events",
      after: "relay_sse_cursor_0",
      eventSource: FakeEventSource,
      onEvent: (event) => events.push(event),
      onInvalidate: (invalidates) => invalidations.push(invalidates),
    });
    const source = FakeEventSource.instances[0];

    expect(source?.url).toBe("/api/v1/events?after=relay_sse_cursor_0");
    expect(source?.init).toEqual({ withCredentials: true });

    source?.open();
    source?.dispatch("query.invalidate", {
      event_id: "relay_sse_1",
      event_type: "query.invalidate",
      occurred_at: "2026-05-13T00:00:01.000Z",
      payload: {
        reason: "host_tunnel_online",
      },
      invalidates: [{ kind: "recent_projects" }, { kind: "join_entries" }],
    });

    expect(connection.status()).toBe("open");
    expect(connection.currentCursor()).toBe("relay_sse_1");
    expect(events.map((event) => event.event_type)).toEqual(["query.invalidate"]);
    expect(invalidations).toEqual([[{ kind: "recent_projects" }, { kind: "join_entries" }]]);

    connection.close();

    expect(connection.status()).toBe("closed");
    expect(source?.closed).toBe(true);
  });

  it("reports heartbeat timeout when no event activity is observed after opening", () => {
    vi.useFakeTimers();
    const errors: WorkspaceEventsClientError[] = [];
    const connection = connectWorkspaceEvents({
      url: "/api/v1/events",
      eventSource: FakeEventSource,
      heartbeatTimeoutMs: 20,
      onError: (error) => errors.push(error),
    });

    FakeEventSource.instances[0]?.open();
    vi.advanceTimersByTime(21);

    expect(connection.status()).toBe("stale");
    expect(errors).toContainEqual({ kind: "heartbeat_timeout" });

    connection.close();
  });

  it("closes failed sources and reconnects from the latest cursor with bounded backoff", async () => {
    vi.useFakeTimers();
    const statuses: string[] = [];
    const connection = connectWorkspaceEvents({
      url: "/api/v1/events",
      eventSource: FakeEventSource,
      reconnectDelaysMs: [3, 10, 30],
      reconnectJitterRatio: 0,
      reconnectResetAfterMs: 100,
      onStatusChange: (status) => statuses.push(status),
    });
    const first = FakeEventSource.instances[0];
    first?.open();
    first?.dispatch("connection.ready", {
      event_id: "workspace_sse_cursor_1",
      event_type: "connection.ready",
      occurred_at: "2026-05-13T00:00:00.000Z",
      payload: {
        server_time: "2026-05-13T00:00:00.000Z",
        current_event_cursor: "workspace_sse_cursor_1",
        replay: { status: "replayed", replayed_event_count: 0 },
        retry_after_ms: 3_000,
        replay_window: { retention_seconds: 300, max_events: 1_000 },
      },
    });

    first?.fail(new Error("disconnected"));
    expect(first?.closed).toBe(true);
    expect(connection.status()).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(2);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    const second = FakeEventSource.instances[1];
    expect(second?.url).toBe("/api/v1/events?after=workspace_sse_cursor_1");
    second?.open();
    second?.fail(new Error("disconnected again"));
    await vi.advanceTimersByTimeAsync(9);
    expect(FakeEventSource.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeEventSource.instances).toHaveLength(3);

    const third = FakeEventSource.instances[2];
    third?.open();
    third?.fail(new Error("disconnected a third time"));
    await vi.advanceTimersByTimeAsync(29);
    expect(FakeEventSource.instances).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeEventSource.instances).toHaveLength(4);
    expect(statuses).toEqual([
      "open",
      "reconnecting",
      "open",
      "reconnecting",
      "open",
      "reconnecting",
    ]);

    connection.close();
  });

  it("pauses reconnect while offline and allows an explicit retry after connectivity returns", () => {
    let online = true;
    const connection = connectWorkspaceEvents({
      url: "/api/v1/events",
      eventSource: FakeEventSource,
      isOnline: () => online,
      reconnectDelaysMs: [3],
      reconnectJitterRatio: 0,
    });
    const first = FakeEventSource.instances[0];
    first?.open();
    online = false;
    first?.fail();

    vi.useFakeTimers();
    vi.advanceTimersByTime(60_000);
    expect(FakeEventSource.instances).toHaveLength(1);

    online = true;
    connection.retryNow();
    expect(FakeEventSource.instances).toHaveLength(2);
    connection.close();
  });
});
