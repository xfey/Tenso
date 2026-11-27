import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createPrefixedId, createRelayProjectRef, ID_PREFIXES } from "@tutti/shared/ids";
import type { ManagedCredentialProjection } from "@tutti/shared/schemas/internal";
import { NativeManagedState } from "./state.js";
import { NativeManagedRuntime, type ManagedRuntimeObservation } from "./runtime.js";
import { parseNativeModelSession } from "./runtime-records.js";
import { parseJournal } from "./records.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const now = new Date("2026-09-14T00:00:00.000Z");
const relayUrl = "https://relay.example.test";
const apiKey = "sk-native-runtime-fixture-private-key";
const owner = { kind: "task", ref: "task_test" } as const;
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-managed-runtime-")));
  roots.push(root);
  const home = join(root, "home"),
    workspace = join(root, "workspace");
  mkdirSync(workspace);
  const state = new NativeManagedState({ tuttiHome: home, relayUrl });
  const journal = state.createDraft({
    workspaceRoot: workspace,
    displayName: "Test",
    surface: "feishu",

    now,
  });
  state.prepared(
    journal.request_ref,
    {
      ...state.preparationBody(journal.request_ref),
      creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
      expires_at: journal.expires_at,
    },
    now,
  );
  state.validation(journal.request_ref, "validated");
  const authority = {
    delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
    grant_ref: createPrefixedId(ID_PREFIXES.projectModelGrant),
    installation_ref: journal.installation_ref,
    relay_project_ref: createRelayProjectRef(),

    funding_kind: "trial",
    state: "active",
    expires_at: null,
    model_access: "not_enabled",
  } as const;
  state.registered(journal.request_ref, authority);
  state.attachProject(journal.request_ref, now);
  const rows = new Map<string, ManagedCredentialProjection>();
  const events: ManagedRuntimeObservation[] = [];
  let creates = 0,
    loseIssue = false,
    failRevoke = false,
    drift = false,
    ttl = 3600;
  const fetchImpl = vi.fn<typeof fetch>((input, options) => {
    if (!(input instanceof URL)) return Promise.reject(new Error("expected URL"));
    if (typeof options?.body !== "string") return Promise.reject(new Error("expected JSON body"));
    const body = JSON.parse(options.body) as {
      session_ref?: string;
      request_ref?: string;
      delegation_ref?: string;
    };
    if (input.pathname.endsWith("/managed-authority/runtime"))
      return Promise.resolve(
        Response.json({
          authorization: `tma3.AAAA.${"A".repeat(86)}`,
          expires_at: Math.floor(now.getTime() / 1000) + 60,
          control_origin: "https://models.example.test",
          delegation_ref: body.delegation_ref,
        }),
      );
    if (input.pathname === "/v2/sessions")
      return Promise.resolve(
        Response.json({
          session_ref: body.session_ref,

          route_ref: "light-v1",
          disposition: "existing",
          provider: {
            base_url: "https://models.example.test/v1",
            model: drift ? "tutti-light-v2" : "tutti-light-v1",
          },
        }),
      );
    if (input.pathname.endsWith("/revoke")) {
      if (failRevoke)
        return Promise.resolve(
          Response.json(
            { error: { code: "credential_revocation_unknown", message: apiKey } },
            { status: 503, headers: { "x-tutti-request-id": "req_revoke_test" } },
          ),
        );
      const ref = input.pathname.split("/").at(-2);
      const row = [...rows.values()].find((row) => row.credential_ref === ref)!;
      row.state = "revoked";
      return Promise.resolve(Response.json({ disposition: "revoked", credential: row }));
    }
    if (input.pathname === "/v2/credentials") {
      const old = rows.get(body.request_ref!);
      if (old)
        return Promise.resolve(Response.json({ disposition: "already_issued", credential: old }));
      creates++;
      const row: ManagedCredentialProjection = {
        credential_ref: createPrefixedId(ID_PREFIXES.managedCredential),
        session_ref: body.session_ref!,
        device_ref: journal.installation_ref.replace(/^host_installation_/, "managed_device_"),
        state: "active",
        expires_at: Math.floor(now.getTime() / 1000) + ttl,
        quota_cap: null,
      };
      rows.set(body.request_ref!, row);
      if (loseIssue) return Promise.reject(new Error("synthetic lost response"));
      return Promise.resolve(
        Response.json({
          disposition: "issued",
          credential: row,
          route_ref: "light-v1",
          provider: {
            base_url: "https://models.example.test/v1",
            model: "tutti-light-v1",
            api_key: apiKey,
          },
        }),
      );
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  const make = () =>
    new NativeManagedRuntime({
      tuttiHome: home,
      relayUrl,
      projectId: journal.project_id,
      fetchImpl,
      now: () => now,
      observe: (event) => {
        events.push(event);
      },
    });
  const privateRoot = join(
    home,
    "credentials",
    "managed",
    createHash("sha256").update(relayUrl).digest("hex"),
  );
  const modelFiles = () =>
    readdirSync(privateRoot)
      .filter((name) => name.startsWith("model-") && name.endsWith(".json"))
      .map((name) => join(privateRoot, name));
  return {
    state,
    journal,
    authority,
    make,
    runtime: make(),
    events,
    fetchImpl,
    rows,
    creates: () => creates,
    modelFiles,
    loseIssue: (value: boolean) => {
      loseIssue = value;
    },
    failRevoke: (value: boolean) => {
      failRevoke = value;
    },
    drift: () => {
      drift = true;
    },
    ttl: (value: number) => {
      ttl = value;
    },
  };
}

it("reads legacy registered journals and active/revoking sessions without changing proofs, routes or credential state", async () => {
  const f = fixture();
  const journal = f.state.read(f.journal.request_ref);
  const legacy = {
    ...journal,
    version: 1,
    tier: "high",
    authority: { ...f.authority, tier: "high" },
  };
  expect(parseJournal(legacy, relayUrl, journal.request_ref)).toEqual(journal);
  expect(() =>
    parseJournal(
      { ...legacy, authority: { ...legacy.authority, tier: "light" } },
      relayUrl,
      journal.request_ref,
    ),
  ).toThrow("managed_journal_invalid");
  f.failRevoke(true);
  await f.runtime.run(owner, 30, () => {
    const active = parseNativeModelSession(JSON.parse(readFileSync(f.modelFiles()[0]!, "utf8")));
    expect(active.state).toBe("active");
    expect(parseNativeModelSession({ ...active, version: 1, tier: "light" })).toEqual(active);
    return Promise.resolve();
  });
  const revoking = parseNativeModelSession(JSON.parse(readFileSync(f.modelFiles()[0]!, "utf8")));
  expect(revoking.state).toBe("revoking");
  expect(parseNativeModelSession({ ...revoking, version: 1, tier: "max" })).toEqual(revoking);
  for (const bad of [
    { ...revoking, version: 1, tier: "other" },
    { ...revoking, version: 1, tier: "light", extra: true },
    { ...revoking, tier: "light" },
  ])
    expect(() => parseNativeModelSession(bad)).toThrow("managed_model_session_invalid");
});

it.each([false, true])(
  "reauthorizes only an explicit replacement journal after disabled=%s, keeping the old route and dropping the old key",
  async (disabled) => {
    const f = fixture();
    const original = await f.runtime.selection(owner);
    f.failRevoke(true);
    await f.runtime.run(owner, 30, () => Promise.resolve("ok"));
    if (disabled) f.state.disableProject(f.journal.project_id, f.journal.request_ref);
    const next = f.state.createDraft({
      workspaceRoot: f.journal.workspace_root,
      displayName: f.journal.display_name,
      surface: f.journal.surface,

      projectId: f.journal.project_id,
      now,
      existing: {
        relayProjectRef: f.authority.relay_project_ref,
        hostSecret: f.journal.host_registration_secret,
        previousRequestRef: f.journal.request_ref,
      },
    });
    f.state.prepared(
      next.request_ref,
      {
        ...f.state.preparationBody(next.request_ref),
        creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
        expires_at: next.expires_at,
      },
      now,
    );
    f.state.validation(next.request_ref, "validated");
    const authority = {
      ...f.authority,
      delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
    };
    f.state.registered(next.request_ref, authority);
    f.state.attachProject(next.request_ref, now);
    const renewed = await f.make().selection(owner);
    expect(renewed.session_ref).not.toBe(original.session_ref);
    expect(renewed.route_ref).toBe(original.route_ref);
    expect(renewed.provider).toEqual(original.provider);
    const lastPin = f.fetchImpl.mock.calls
      .filter(([url]) => (url as URL).pathname === "/v2/sessions")
      .at(-1);
    const pinBody = lastPin?.[1]?.body;
    if (typeof pinBody !== "string") throw new Error("Expected serialized session pin request");
    expect(JSON.parse(pinBody)).toMatchObject({ route_ref: original.route_ref });
    expect(readFileSync(f.modelFiles()[0]!, "utf8")).not.toContain(apiKey);
    f.drift();
    await expect(f.make().selection(owner)).rejects.toThrow("managed_route_changed");
  },
);

it("selects before issuing and renews keys on the same durable route without persisting secrets elsewhere", async () => {
  const f = fixture();
  const selected = await f.runtime.selection(owner);
  expect(f.creates()).toBe(0);
  const invoke = () =>
    f.make().run(owner, 1200, (access) => {
      expect(access.session_ref).toBe(selected.session_ref);
      expect(access.provider.api_key).toBe(apiKey);
      expect(access.route_ref).toBe(selected.route_ref);
      const file = f.modelFiles()[0]!;
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readFileSync(file, "utf8")).toContain(apiKey);
      return Promise.resolve("model result");
    });
  expect(await invoke()).toBe("model result");
  expect(await invoke()).toBe("model result");
  expect(f.creates()).toBe(2);
  expect([...f.rows.values()].every((row) => row.state === "revoked")).toBe(true);
  expect(readFileSync(f.modelFiles()[0]!, "utf8")).not.toContain(apiKey);
  expect(JSON.stringify(f.events)).not.toContain(apiKey);
});

it("recovers visible-once response loss by revoking the original before issuing a replacement", async () => {
  const f = fixture(),
    action = vi.fn(() => Promise.resolve("done"));
  f.loseIssue(true);
  await expect(f.runtime.run(owner, 1200, action)).rejects.toThrow("managed_control_unavailable");
  expect(action).not.toHaveBeenCalled();
  expect(f.creates()).toBe(1);
  f.loseIssue(false);
  expect(await f.make().run(owner, 1200, action)).toBe("done");
  expect(f.creates()).toBe(2);
  expect(action).toHaveBeenCalledTimes(1);
  expect([...f.rows.values()].every((row) => row.state === "revoked")).toBe(true);
});

it("keeps successful model output and a durable revoke-pending record when cleanup cannot be confirmed", async () => {
  const f = fixture();
  f.failRevoke(true);
  expect(await f.runtime.run(owner, 1200, () => Promise.resolve("done"))).toBe("done");
  const text = readFileSync(f.modelFiles()[0]!, "utf8");
  expect(text).toContain("revoking");
  expect(text).not.toContain(apiKey);
  const action = vi.fn(() => Promise.resolve("next"));
  await expect(f.make().run(owner, 1200, action)).rejects.toThrow("credential_revocation_unknown");
  expect(action).not.toHaveBeenCalled();
  expect(f.creates()).toBe(1);
  f.failRevoke(false);
  expect(await f.make().run(owner, 1200, action)).toBe("next");
  expect(JSON.stringify(f.events)).not.toContain(apiKey);
});

it("does not switch an existing Thread's model or start with a too-short key", async () => {
  const f = fixture(),
    action = vi.fn(() => Promise.resolve());
  await f.runtime.selection(owner);
  f.drift();
  await expect(f.runtime.run(owner, 1200, action)).rejects.toThrow("managed_route_changed");
  expect(f.creates()).toBe(0);
  const short = fixture();
  short.ttl(60);
  await expect(short.runtime.run(owner, 1200, action)).rejects.toThrow(
    "managed_credential_policy_invalid",
  );
  expect(action).not.toHaveBeenCalled();
  expect([...short.rows.values()][0]?.state).toBe("revoked");
});

it("rejects concurrent owners of one session and releases its OS lease after an error", async () => {
  const f = fixture();
  let entered!: () => void, finish!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const first = f.runtime.run(owner, 1200, async () => {
    entered();
    await pending;
    throw new Error("model failure");
  });
  const rejected = expect(first).rejects.toThrow("model failure");
  await ready;
  await expect(f.make().run(owner, 1200, () => Promise.resolve())).rejects.toThrow(
    "managed_session_busy",
  );
  finish();
  await rejected;
  expect(await f.make().run(owner, 1200, () => Promise.resolve("next"))).toBe("next");
});

it.each([3600, 3780, 3781, 7200])(
  "requires a key covering a 60-minute Task, setup and safety margin (TTL %i seconds)",
  async (ttl) => {
    const f = fixture();
    f.ttl(ttl);
    const action = vi.fn(() => Promise.resolve("done"));
    const run = f.runtime.run(owner, 3720, action);
    if (ttl <= 3780) {
      await expect(run).rejects.toThrow("managed_credential_policy_invalid");
      expect(action).not.toHaveBeenCalled();
    } else {
      await expect(run).resolves.toBe("done");
      expect(action).toHaveBeenCalledTimes(1);
    }
    expect([...f.rows.values()].every((row) => row.state === "revoked")).toBe(true);
  },
);

it("retires only this project's cached keys without claiming remote revocation", async () => {
  const f = fixture();
  let active: unknown;
  await f.runtime.run(owner, 30, () => {
    active = JSON.parse(readFileSync(f.modelFiles()[0]!, "utf8"));
    return Promise.resolve();
  });
  const path = f.modelFiles()[0]!;
  // Restore a crash-left active record; the real Host must be proven stopped by the caller.
  writeFileSync(path, JSON.stringify(active));
  const otherPath = path.replace(/model-[a-f0-9]+/, `model-${"a".repeat(64)}`);
  const other = { ...(active as object), project_id: createPrefixedId(ID_PREFIXES.project) };
  writeFileSync(otherPath, JSON.stringify(other), { mode: 0o600 });
  const calls = f.fetchImpl.mock.calls.length;
  f.runtime.retireLocalCredentialCopies();
  f.runtime.retireLocalCredentialCopies();
  const retired = readFileSync(path, "utf8");
  expect(parseNativeModelSession(JSON.parse(retired)).state).toBe("revoking");
  expect(retired).not.toContain(apiKey);
  expect(retired).not.toContain('"provider":');
  expect(JSON.parse(readFileSync(otherPath, "utf8"))).toEqual(other);
  expect(f.fetchImpl).toHaveBeenCalledTimes(calls);
});
