import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createIdempotencyKey,
  createPrefixedId,
  createRelayProjectRef,
  ID_PREFIXES,
} from "@tutti/shared/ids";
import { afterEach, beforeEach, expect, it } from "vitest";
import { NativeManagedState } from "./state.js";
import { ManagedPrivateStore } from "./private-store.js";
import { parseJournal } from "./records.js";

let root: string, home: string, workspace: string, state: NativeManagedState;
const now = new Date("2026-09-14T00:00:00.000Z");
const origin = "https://relay.example.test";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tutti-native-authority-"));
  home = join(root, "home");
  workspace = join(root, "project");
  mkdirSync(workspace);
  state = new NativeManagedState({ tuttiHome: home, relayUrl: origin });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const draft = () =>
  state.createDraft({
    workspaceRoot: workspace,
    displayName: "Trial",
    surface: "feishu",

    now,
  });
const privateRoot = () =>
  join(home, "credentials", "managed", createHash("sha256").update(origin).digest("hex"));

it("atomically upgrades old private drafts without rotating proofs or extending consent", () => {
  const row = draft();
  const files = new ManagedPrivateStore(privateRoot());
  const actual = `${row.request_ref}.json`;
  const legacy = { ...row, version: 1, tier: "light" };
  files.transaction(() => files.write(actual, legacy));
  expect(state.read(row.request_ref)).toEqual(row);
  expect(files.read(actual)).toEqual(row);
  for (const invalid of [
    { ...legacy, tier: "unknown" },
    { ...legacy, injected: true },
    { ...row, tier: "light" },
  ])
    expect(() => parseJournal(invalid, origin, row.request_ref)).toThrow("managed_journal_invalid");
});

it("persists an origin-scoped private installation; reload and restart do not rotate it", () => {
  const installation = state.installation(now);
  expect(
    new NativeManagedState({ tuttiHome: home, relayUrl: origin + "/" }).installation(),
  ).toEqual(installation);
  expect(
    new NativeManagedState({
      tuttiHome: home,
      relayUrl: "https://other.example.test",
    }).installation().installation_ref,
  ).not.toBe(installation.installation_ref);
  expect(statSync(privateRoot()).mode & 0o777).toBe(0o700);
  expect(statSync(join(privateRoot(), "installation.json")).mode & 0o777).toBe(0o600);
});

it("exports only exact hashes for browser preparation and leaves the workspace untouched", () => {
  const row = draft();
  const body = state.preparationBody(row.request_ref);
  expect(body).toMatchObject({
    project_id: row.project_id,
    trial_consent: "trial-project-v1",
    expires_before: row.expires_at,
  });
  for (const forbidden of [
    row.handoff_token,
    row.host_registration_secret,
    state.installation().secret,
    workspace,
  ])
    expect(JSON.stringify(body)).not.toContain(forbidden);
  expect(readdirSync(workspace)).toEqual([]);
});

it("recovers the same draft without extending its lifetime or accepting another target", () => {
  const row = draft();
  const options = {
    requestRef: row.request_ref,
    workspaceRoot: workspace,
    displayName: "Trial",
    surface: "feishu" as const,

    now: new Date(now.getTime() + 60_000),
  };
  expect(state.createDraft(options)).toEqual(row);
  expect(() => state.createDraft({ ...options, displayName: "Other project" })).toThrow(
    "managed_creation_mismatch",
  );
  expect(() => state.read("../installation")).toThrow("managed_request_ref_invalid");
});

it("requires matching native receipts; unknown validation cannot become a registration", () => {
  const row = draft();
  const receipt = {
    ...state.preparationBody(row.request_ref),
    creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
    expires_at: row.expires_at,
  };
  expect(() => state.bootstrap(row.request_ref, now)).toThrow("managed_creation_not_validated");
  expect(() =>
    state.prepared(
      row.request_ref,
      { ...receipt, installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation) },
      now,
    ),
  ).toThrow("managed_preparation_mismatch");
  state.prepared(row.request_ref, receipt, now);
  state.validation(row.request_ref, "validation_unknown");
  expect(() => state.bootstrap(row.request_ref, now)).toThrow("managed_creation_not_validated");
  state.validation(row.request_ref, "validated");
  expect(state.bootstrap(row.request_ref, now).kind).toBe("managed_project_authority_v2");
  const authority = {
    delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
    grant_ref: createPrefixedId(ID_PREFIXES.projectModelGrant),
    relay_project_ref: createRelayProjectRef(),
    installation_ref: row.installation_ref,

    funding_kind: "trial" as const,
    expires_at: null,
    state: "active" as const,
    model_access: "not_enabled" as const,
  };
  state.registered(row.request_ref, authority);
  const restarted = new NativeManagedState({ tuttiHome: home, relayUrl: origin });
  expect(restarted.read(row.request_ref).state).toBe("registered");
  expect(restarted.bootstrap(row.request_ref, new Date("2028-01-01T00:00:00Z")).creation_ref).toBe(
    receipt.creation_ref,
  );
  expect(() =>
    restarted.registered(row.request_ref, {
      ...authority,
      relay_project_ref: createRelayProjectRef(),
    }),
  ).toThrow("managed_registration_mismatch");
});

it("rejects insecure / linked identity rather than silently replacing it", () => {
  state.installation();
  const path = join(privateRoot(), "installation.json");
  chmodSync(path, 0o644);
  expect(() => state.installation()).toThrow("managed_private_file_invalid");
  chmodSync(path, 0o600);
  rmSync(path);
  const outside = join(root, "outside.json");
  writeFileSync(outside, "{}", { mode: 0o600 });
  symlinkSync(outside, path);
  expect(() => state.installation()).toThrow("managed_private_state_unavailable");
  expect(readFileSync(outside, "utf8")).toBe("{}");
});

it("rejects repository-backed state and workspace overlap before creating a draft", () => {
  const repo = join(root, "repo");
  mkdirSync(repo);
  mkdirSync(join(repo, ".git"));
  expect(
    () => new NativeManagedState({ tuttiHome: join(repo, "private"), relayUrl: origin }),
  ).toThrow("managed_state_in_repository");
  expect(readdirSync(repo)).toEqual([".git"]);
  expect(() =>
    state.createDraft({
      workspaceRoot: home,
      displayName: "Bad",
      surface: "standalone",
    }),
  ).toThrow("managed_state_in_workspace");
});

it("serializes separate store instances and releases locks even when a transaction fails", () => {
  const a = new ManagedPrivateStore(privateRoot()),
    b = new ManagedPrivateStore(privateRoot());
  expect(() => a.transaction(() => b.transaction(() => 1))).toThrow("managed_state_busy");
  expect(b.transaction(() => "ready")).toBe("ready");
  expect(() => state.read(createIdempotencyKey())).toThrow("managed_journal_invalid");
  expect(state.installation().secret).toHaveLength(43);
  expect(
    readFileSync(join(privateRoot(), "serialization.sqlite")).includes(
      Buffer.from(state.installation().secret),
    ),
  ).toBe(false);
});

it.each([
  "http://example.test",
  "https://user:pass@example.test",
  "https://example.test/path",
  "https://example.test/?secret=x",
])("rejects unsafe Relay origin %s", (relayUrl) => {
  expect(() => new NativeManagedState({ tuttiHome: home, relayUrl })).toThrow(
    "managed_relay_origin_invalid",
  );
});
