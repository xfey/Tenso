import { expect, it, vi } from "vitest";
import {
  createIdempotencyKey,
  createPrefixedId,
  createProjectId,
  createRelayAccountRef,
  createRelayProjectRef,
  ID_PREFIXES,
} from "@tutti/shared/ids";
import {
  prepareNativeConsoleAuthority,
  readNativeCreationAuthority,
  readNativeHostAuthority,
  readNativeConsoleAccountUsage,
} from "./project-authority.js";

const body = {
  request_ref: createIdempotencyKey(),
  project_id: createProjectId(),
  installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
  installation_secret: "i".repeat(43),
  handoff_token: "h".repeat(43),
  host_registration_secret: "s".repeat(43),
};
const relayUrl = "https://relay.example.test";

it("reads credit through a fixed native path with strict metadata and no provisioning / redirects", async () => {
  const consoleToken = "c".repeat(43);
  const usage = { state: "ready", unit: "newapi_quota", remaining: -2, used: 3, request_count: 1 };
  const fetchImpl = vi.fn<typeof fetch>((url, init) => {
    expect((url as URL).href).toBe(relayUrl + "/host-control/v1/managed-authority/account-usage");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(init!.body as string)).toEqual({ console_token: consoleToken });
    expect(init!.headers).not.toHaveProperty("cookie");
    return Promise.resolve(Response.json(usage));
  });
  await expect(
    readNativeConsoleAccountUsage({ relayUrl, consoleToken, fetchImpl }),
  ).resolves.toEqual(usage);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  fetchImpl.mockResolvedValueOnce(Response.json({ ...usage, api_key: "never-accept" }));
  await expect(
    readNativeConsoleAccountUsage({ relayUrl, consoleToken, fetchImpl }),
  ).rejects.toThrow("managed_authority_invalid_response");
  await expect(
    readNativeConsoleAccountUsage({ relayUrl, consoleToken: "invalid", fetchImpl }),
  ).rejects.toThrow("managed_authority_invalid_request");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  "binds Console confirmation to the fixed draft and rejects mismatched receipts (%s)",
  async (mismatch) => {
    const preparation = {
      request_ref: body.request_ref,
      project_id: body.project_id,
      installation_ref: body.installation_ref,
      surface: "feishu" as const,
      installation_secret_hash: `sha256:${"a".repeat(64)}`,
      handoff_token_hash: `sha256:${"b".repeat(64)}`,
      host_registration_secret_hash: `sha256:${"c".repeat(64)}`,
      trial_consent: "trial-project-v1" as const,
    };
    const input = { console_token: "c".repeat(43), preparation };
    const result = projection().creation;
    if (mismatch) result.project_id = createProjectId();
    const fetchImpl = vi.fn<typeof fetch>((url, init) => {
      expect((url as URL).href).toBe(relayUrl + "/host-control/v1/managed-authority/prepare");
      expect(init).toMatchObject({ method: "POST", redirect: "error" });
      expect(JSON.parse(init?.body as string)).toEqual(input);
      expect(init?.headers).not.toHaveProperty("cookie");
      return Promise.resolve(Response.json(result));
    });
    const operation = prepareNativeConsoleAuthority({ relayUrl, body: input, fetchImpl });
    if (mismatch) await expect(operation).rejects.toThrow("managed_authority_invalid_response");
    else await expect(operation).resolves.toEqual(result);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  },
);
function projection() {
  return {
    request_ref: body.request_ref,
    account_ref: createRelayAccountRef(),
    creation: {
      creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
      project_id: body.project_id,
      installation_ref: body.installation_ref,
      surface: "feishu",

      state: "prepared",
      expires_at: "2026-09-14T01:00:00.000Z",
    },
  };
}

it("uses only a fixed native POST with no redirect or retry", async () => {
  const result = projection();
  const fetchImpl = vi.fn<typeof fetch>((url, init) => {
    expect(url).toBeInstanceOf(URL);
    expect((url as URL).href).toBe(relayUrl + "/host-control/v1/managed-authority/preparation");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(init!.body as string)).toEqual(body);
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    return Promise.resolve(Response.json(result));
  });
  expect(await readNativeCreationAuthority({ relayUrl, body, fetchImpl })).toEqual(result);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it.each([
  "http://relay.example.test",
  "https://user:secret@relay.example.test",
  "https://relay.example.test/other",
  "https://relay.example.test/?token=secret",
])("rejects an unsafe origin before sending native proofs: %s", async (origin) => {
  const fetchImpl = vi.fn<typeof fetch>();
  await expect(readNativeCreationAuthority({ relayUrl: origin, body, fetchImpl })).rejects.toThrow(
    "managed_relay_origin_invalid",
  );
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each(["request", "project", "installation", "extra", "missing_authority"])(
  "rejects a mismatched or secret-bearing %s response",
  async (kind) => {
    const result = projection();
    if (kind === "request") result.request_ref = createIdempotencyKey();
    if (kind === "project") result.creation.project_id = createProjectId();
    if (kind === "installation")
      result.creation.installation_ref = createPrefixedId(ID_PREFIXES.hostInstallation);
    if (kind === "extra") Object.assign(result, { api_key: "must-not-be-echoed" });
    if (kind === "missing_authority") result.creation.state = "activated";
    await expect(
      readNativeCreationAuthority({
        relayUrl,
        body,
        fetchImpl: () => Promise.resolve(Response.json(result)),
      }),
    ).rejects.toThrow("managed_authority_invalid_response");
  },
);

it.each(["unknown_error", "html", "oversized", "network"])(
  "retains safe diagnostics, not raw %s details or credentials",
  async (kind) => {
    const fetchImpl = vi.fn<typeof fetch>(() => {
      if (kind === "network") return Promise.reject(new Error(body.installation_secret));
      return Promise.resolve(
        new Response(
          kind === "html"
            ? "<html>" + body.handoff_token
            : kind === "oversized"
              ? "x".repeat(20_000)
              : JSON.stringify({
                  error: { code: body.installation_secret, message: body.handoff_token },
                }),
          { status: 502, headers: { "x-tutti-request-id": "diag_123" } },
        ),
      );
    });
    try {
      await readNativeCreationAuthority({ relayUrl, body, fetchImpl });
      expect.fail("must reject");
    } catch (error) {
      expect(error).toHaveProperty(
        "code",
        kind === "html" || kind === "oversized"
          ? "managed_authority_invalid_response"
          : "managed_authority_unavailable",
      );
      if (kind !== "network") expect(error).toHaveProperty("requestId", "diag_123");
      expect(JSON.stringify(error)).not.toContain(body.installation_secret);
      expect(JSON.stringify(error)).not.toContain(body.handoff_token);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  },
);

it("preserves allowlisted rejection codes, discards untrusted diagnostic IDs", async () => {
  await expect(
    readNativeCreationAuthority({
      relayUrl,
      body,
      fetchImpl: () =>
        Promise.resolve(
          Response.json(
            { error: { code: "installation_proof_invalid" } },
            { status: 403, headers: { "x-tutti-request-id": "https://secret.invalid/" } },
          ),
        ),
    }),
  ).rejects.toMatchObject({
    code: "installation_proof_invalid",
    status: 403,
    requestId: undefined,
  });
});

it("binds live authority status to all requested identities", async () => {
  const proof = {
    project_id: body.project_id,
    relay_project_ref: createRelayProjectRef(),
    delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
    installation_ref: body.installation_ref,
    installation_secret: body.installation_secret,
    host_registration_secret: body.host_registration_secret,
  };
  const authority = {
    delegation_ref: proof.delegation_ref,
    relay_project_ref: proof.relay_project_ref,
    installation_ref: proof.installation_ref,
    grant_ref: createPrefixedId(ID_PREFIXES.projectModelGrant),
    expires_at: null,
    funding_kind: "trial",
    state: "active",

    model_access: "not_enabled",
  };
  const fetchImpl: typeof fetch = () => Promise.resolve(Response.json(authority));
  expect(await readNativeHostAuthority({ relayUrl, body: proof, fetchImpl })).toEqual(authority);
  await expect(
    readNativeHostAuthority({
      relayUrl,
      body: { ...proof, delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation) },
      fetchImpl,
    }),
  ).rejects.toThrow("managed_authority_invalid_response");
});
