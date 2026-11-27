import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectLocalConsoleBrowser, LOCAL_CONSOLE_IDLE_CHECK_MS } from "./local-console-bridge.js";
import type { TuttiApiFetch } from "./http.js";

function fixture() {
  const calls: { port: string; stage: string; method?: string; path?: string }[] = [];
  let expired = false;
  let fault: "none" | "network" | "post_response" | "read" | "refusal" | "setup_expired" = "none";
  let port = "49001";
  const entry = () => `http://127.0.0.1:${port}/console#access_token=${"a".repeat(43)}`;
  const response = (data: unknown, status = 200) => ({
    ok: status === 200,
    status,
    text: () => Promise.resolve(JSON.stringify(data)),
  });
  const transport: TuttiApiFetch = async (input, init) => {
    await Promise.resolve();
    const url = new URL(input);
    const body = init?.body
      ? (JSON.parse(init.body) as { method?: string; path?: string })
      : undefined;
    const stage = url.pathname.split("/").at(-1)!;
    calls.push({ port: url.port, stage, ...body });
    if (fault === "network") throw new Error("network");
    if (stage === "session") {
      expired = false;
      return response({ bridge_token: "b".repeat(43) });
    }
    if (stage === "account") return response({ access_token: "c".repeat(43) });
    if (stage !== "request") return response({ status: "ready" });
    if (expired)
      return response({ error: { code: "bridge_session_required", message: "expired" } }, 401);
    if (body?.path === "/bootstrap")
      return response({ account_gate: { status: "ready" }, csrf_token: "bridge" });
    if (
      fault === "setup_expired" &&
      ["/managed-projects/authorize", "/account/managed-usage"].includes(body?.path ?? "")
    ) {
      fault = "none";
      return response(
        { error: { code: "console_setup_access_invalid", request_id: "req_setup" } },
        401,
      );
    }
    if (body?.path === "/account/managed-usage")
      return response({ state: "not_initialized", unit: "newapi_quota" });
    if (fault === "read" && body?.path === "/projects") throw new Error("lost read");
    if (body?.method === "POST" && fault === "post_response") {
      fault = "none";
      throw new Error("accepted command response lost");
    }
    if (body?.method === "POST" && fault === "refusal")
      return response({ error: { code: "operation_busy", message: "busy" } }, 409);
    return response(body?.path === "/projects" ? { projects: [] } : { status: "ok" });
  };
  const registerAccount = vi.fn(() => Promise.resolve());
  const recoverAccessUrl = vi.fn(() => Promise.resolve(entry()));
  const onLost = vi.fn();
  const states: string[] = [];
  const options = {
    accessUrl: entry(),
    accountDisplayName: "Test",
    signal: new AbortController().signal,
    fetch: transport,
    registerAccount,
    recoverAccessUrl,
    onLost,
    onStateChange: (state: string) => states.push(state),
  };
  return {
    options,
    calls,
    registerAccount,
    recoverAccessUrl,
    onLost,
    states,
    expire: () => {
      expired = true;
    },
    fault: (value: typeof fault) => {
      fault = value;
    },
    port: (value: string) => {
      port = value;
    },
    count: (path: string) => calls.filter((call) => call.path === path).length,
  };
}

describe("Local Console activity and recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-11T00:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("checks only after five minutes without successful local activity; no cloud keepalive", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    vi.setSystemTime(Date.now() + LOCAL_CONSOLE_IDLE_CHECK_MS - 1);
    await bridge.check();
    expect(f.count("/heartbeat")).toBe(0);
    await bridge.client.getProjects();
    vi.setSystemTime(Date.now() + LOCAL_CONSOLE_IDLE_CHECK_MS - 1);
    await bridge.check();
    expect(f.count("/heartbeat")).toBe(0);
    vi.setSystemTime(Date.now() + 1);
    await Promise.all([bridge.check(), bridge.check(), bridge.check()]);
    expect(f.count("/heartbeat")).toBe(1);
    expect(f.registerAccount).toHaveBeenCalledTimes(1);
    expect(f.recoverAccessUrl).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it("shares one recovery across wake and operations, preserving client identity and sending an unsent POST once", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options),
      client = bridge.client;
    vi.setSystemTime(Date.now() + 16 * 60_000);
    f.expire();
    f.port("49002");
    const outcomes = await Promise.all([bridge.check(), client.getProjects(), client.pickFolder()]);
    expect(outcomes[1]).toEqual({ projects: [] });
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(1);
    expect(f.registerAccount).toHaveBeenCalledTimes(2);
    expect(f.count("/folders/pick")).toBe(1);
    expect(f.calls.at(-1)?.port).toBe("49002");
    expect(bridge.client).toBe(client);
    expect(bridge.signal.aborted).toBe(false);
    expect(bridge.state).toBe("ready");
    expect(f.onLost).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it("renews the absolute twelve-hour session even with recent activity", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    vi.setSystemTime(Date.now() + 12 * 60 * 60_000 - 1);
    await bridge.client.getProjects();
    vi.setSystemTime(Date.now() + 2);
    await bridge.client.getProjects();
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(1);
    expect(bridge.state).toBe("ready");
    bridge.dispose();
  });

  it("renews before a setup action crosses the twelve-hour deadline without extra cloud polling", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    vi.setSystemTime(Date.now() + 12 * 60 * 60_000 - 4 * 60_000);
    await Promise.all([bridge.client.pickFolder(), bridge.client.getProjects()]);
    expect(f.registerAccount).toHaveBeenCalledTimes(2);
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(1);
    expect(f.count("/folders/pick")).toBe(1);
    expect(f.count("/heartbeat")).toBe(0);
    bridge.dispose();
  });

  it("recovers rejected setup credentials using the current account without replaying authorization", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.fault("setup_expired");
    await expect(bridge.client.authorizeManagedProject("fixture")).rejects.toMatchObject({
      code: "console_setup_access_invalid",
      requestId: "req_setup",
    });
    await bridge.client.getProjects();
    expect(f.count("/managed-projects/authorize")).toBe(1);
    expect(f.registerAccount).toHaveBeenCalledTimes(2);
    expect(bridge.state).toBe("ready");
    bridge.dispose();
  });

  it("silently restores the explicitly read-only credit POST once", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.fault("setup_expired");
    await expect(bridge.client.readAccountUsage()).resolves.toEqual({
      state: "not_initialized",
      unit: "newapi_quota",
    });
    expect(f.count("/account/managed-usage")).toBe(2);
    expect(f.registerAccount).toHaveBeenCalledTimes(2);
    bridge.dispose();
  });

  it("does not renew a genuinely expired account or keep retrying it", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.registerAccount.mockRejectedValueOnce(new Error("account_session_required"));
    vi.setSystemTime(Date.now() + 12 * 60 * 60_000);
    await expect(bridge.client.pickFolder()).rejects.toThrow();
    await expect(bridge.check()).rejects.toThrow();
    expect(f.count("/folders/pick")).toBe(0);
    expect(f.registerAccount).toHaveBeenCalledTimes(2);
    expect(bridge.state).toBe("lost");
    bridge.dispose();
  });

  it("does not replay a dispatched mutation whose response was lost, but recovers subsequent reads", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.fault("post_response");
    await expect(bridge.client.stopProject("prj_fixture")).rejects.toMatchObject({
      code: "network_error",
    });
    await expect(bridge.client.getProjects()).resolves.toEqual({ projects: [] });
    expect(f.count("/projects/prj_fixture/stop")).toBe(1);
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(1);
    bridge.dispose();
  });

  it("does not replay a dispatched POST even when its bridge returned an expired session", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.expire();
    await expect(bridge.client.pickFolder()).rejects.toMatchObject({
      code: "bridge_session_required",
    });
    await bridge.client.getProjects();
    expect(f.count("/folders/pick")).toBe(1);
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(1);
    bridge.dispose();
  });

  it("recovers an expired read once without surfacing a reconnect error", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.expire();
    await expect(bridge.client.getProjects()).resolves.toEqual({ projects: [] });
    expect(f.count("/projects")).toBe(2);
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(1);
    expect(f.onLost).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it("latches persistent failure until manual reconnect instead of retrying on every poll", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.fault("network");
    await expect(bridge.client.getProjects()).rejects.toThrow();
    const count = f.calls.length;
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(Date.now() + LOCAL_CONSOLE_IDLE_CHECK_MS);
      await expect(bridge.check()).rejects.toThrow();
      await expect(bridge.client.getProjects()).rejects.toThrow();
    }
    expect(f.calls).toHaveLength(count);
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(1);
    expect(f.onLost).toHaveBeenCalledTimes(1);
    expect(bridge.state).toBe("lost");
    f.fault("none");
    await bridge.reconnect();
    expect(bridge.state).toBe("ready");
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(2);
    await expect(bridge.client.getProjects()).resolves.toEqual({ projects: [] });
    bridge.dispose();
  });

  it("bounds read replay when even the newly connected session loses transport", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.fault("read");
    await expect(bridge.client.getProjects()).rejects.toThrow();
    await expect(bridge.check()).rejects.toThrow();
    expect(f.count("/projects")).toBe(2);
    expect(f.recoverAccessUrl).toHaveBeenCalledTimes(1);
    expect(bridge.state).toBe("lost");
    bridge.dispose();
  });

  it("leaves ordinary operation refusals alone", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    f.fault("refusal");
    await expect(bridge.client.pickFolder()).rejects.toMatchObject({
      code: "operation_busy",
      statusCode: 409,
    });
    expect(f.recoverAccessUrl).not.toHaveBeenCalled();
    expect(bridge.state).toBe("ready");
    bridge.dispose();
  });

  it("cancels an unsent action independently while another caller finishes shared recovery", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    let release!: (url: string) => void;
    f.recoverAccessUrl.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    f.expire();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    const recovery = bridge.check();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const abort = new AbortController();
    const action = bridge.client.createProjectFolder(
      { request_ref: "folder_fixture", display_name: "Test" },
      abort.signal,
    );
    const cancelled = expect(action).rejects.toMatchObject({ code: "request_aborted" });
    abort.abort();
    await cancelled;
    release(f.options.accessUrl);
    await recovery;
    expect(f.count("/folders/create")).toBe(0);
    expect(bridge.state).toBe("ready");
    bridge.dispose();
  });

  it("disposal during recovery prevents late account completion and queued mutations", async () => {
    const f = fixture(),
      bridge = await connectLocalConsoleBrowser(f.options);
    let release!: () => void;
    f.registerAccount.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    f.expire();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    const action = bridge.client.pickFolder();
    const failed = expect(action).rejects.toThrow();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    bridge.dispose();
    release();
    await failed;
    expect(f.calls.filter((call) => call.stage === "complete")).toHaveLength(1);
    expect(f.count("/folders/pick")).toBe(0);
    expect(f.onLost).not.toHaveBeenCalled();
  });
});
