import { describe, expect, it, vi } from "vitest";
import { connectLocalConsoleBrowser } from "./local-console-bridge.js";
import type { TuttiApiFetch } from "./http.js";

function fixture() {
  const calls: { path: string; body: unknown; credentials: string | undefined }[] = [];
  let lost = false,
    broken = false;
  const transport: TuttiApiFetch = (url, init) => {
    const path = new URL(url).pathname;
    const body = (init?.body ? JSON.parse(init.body) : undefined) as { path?: string } | undefined;
    calls.push({ path, body, credentials: init?.credentials });
    if (broken) return Promise.reject(new Error("network"));
    const data = path.endsWith("/session")
      ? { bridge_token: "b".repeat(43) }
      : path.endsWith("/account")
        ? { access_token: "c".repeat(43) }
        : path.endsWith("/request") && body?.path === "/bootstrap"
          ? {
              account_gate: { status: "ready" },
              csrf_token: "bridge",
              invocation: { source: "desktop" },
              version: "0.1.123",
              platform: "darwin",
              folder_picker: "macos",
            }
          : path.endsWith("/request") && body?.path === "/projects"
            ? { projects: [] }
            : { status: "ready" };
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify(data)),
    });
  };
  const registerAccount = vi.fn(() => Promise.resolve());
  const options = {
    accessUrl: `http://127.0.0.1:49001/console#access_token=${"a".repeat(43)}`,
    accountDisplayName: "Test",
    registerAccount,
    onLost: () => {
      lost = true;
    },
    signal: new AbortController().signal,
    fetch: transport,
  };
  return {
    calls,
    options,
    registerAccount,
    break: () => {
      broken = true;
    },
    lost: () => lost,
  };
}

describe("Console browser transport", () => {
  it("exchanges separate account context, sends no cookies, and disposes without stopping hosts", async () => {
    const f = fixture();
    const bridge = await connectLocalConsoleBrowser(f.options);
    expect(f.registerAccount).toHaveBeenCalledExactlyOnceWith("c".repeat(43));
    expect(await bridge.client.getProjects()).toEqual({ projects: [] });
    expect(f.calls.every((call) => call.credentials === "omit")).toBe(true);
    expect(f.calls.at(-1)?.body).toEqual({ method: "GET", path: "/projects" });
    await bridge.client.discoverModels({
      base_url: "https://models.example.test",
      api_key: "synthetic-key",
    });
    expect(f.calls.at(-1)).toMatchObject({
      path: "/local-console/bridge/v1/request",
      body: { method: "POST", path: "/providers/models" },
    });
    bridge.dispose();
    bridge.dispose();
    expect(bridge.signal.aborted).toBe(true);
    await expect(bridge.client.getProjects()).rejects.toThrow();
    expect(f.calls.filter((call) => call.path.endsWith("/disconnect"))).toHaveLength(1);
    expect(f.calls.some((call) => JSON.stringify(call.body ?? null).includes("/stop"))).toBe(false);
    expect(f.lost()).toBe(false);
  });
  it("rejects unsafe entry URLs before fetching and drops connection on transport loss", async () => {
    for (const accessUrl of [
      "http://localhost:49001/console#access_token=" + "a".repeat(43),
      "https://evil.test/console",
      "http://127.0.0.1:49001/control#access_token=" + "a".repeat(43),
    ]) {
      const f = fixture();
      await expect(connectLocalConsoleBrowser({ ...f.options, accessUrl })).rejects.toThrow();
      expect(f.calls).toHaveLength(0);
    }
    const f = fixture();
    const bridge = await connectLocalConsoleBrowser(f.options);
    f.break();
    await expect(bridge.client.heartbeat()).rejects.toThrow();
    expect(f.lost()).toBe(true);
    expect(bridge.signal.aborted).toBe(true);
  });
  it("does not complete account exchange after cancellation during registration", async () => {
    const f = fixture(),
      abort = new AbortController();
    await expect(
      connectLocalConsoleBrowser({
        ...f.options,
        signal: abort.signal,
        registerAccount: () => {
          abort.abort();
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow();
    expect(f.calls.some((call) => call.path.endsWith("/account/complete"))).toBe(false);
  });
});
