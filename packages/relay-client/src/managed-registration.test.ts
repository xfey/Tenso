import {
  createIdempotencyKey,
  createPrefixedId,
  createProjectId,
  createRelayProjectRef,
  ID_PREFIXES,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";
import {
  registerRelayHostConnection,
  type RegisterRelayHostConnectionOptions,
} from "./host-control.js";

describe("managed registration negotiation", () => {
  function input(): RegisterRelayHostConnectionOptions {
    return {
      relayUrl: "http://127.0.0.1:4370",
      projectId: createProjectId(),
      hostRegistrationSecret: "h".repeat(43),
      displayName: "Fixture",
      serverVersion: "0.0.0",
      managedBootstrap: {
        kind: "managed_project_authority_v2",
        creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
        installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
        handoff_token: "t".repeat(43),
        installation_secret: "i".repeat(43),
      },
    };
  }
  it("preserves the private bootstrap and validates the non-secret authority response", async () => {
    const options = input();
    const authority = {
      delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
      grant_ref: createPrefixedId(ID_PREFIXES.projectModelGrant),
      installation_ref: options.managedBootstrap!.installation_ref,
      relay_project_ref: createRelayProjectRef(),

      expires_at: null,
      funding_kind: "trial",
      state: "active",
      model_access: "not_enabled",
    };
    const result = await registerRelayHostConnection({
      ...options,
      fetch: (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("Expected JSON body");
        const body = JSON.parse(init.body) as { payload: { managed_bootstrap: unknown } };
        expect(body.payload.managed_bootstrap).toEqual(options.managedBootstrap);
        return Promise.resolve(
          Response.json({
            command_id: createIdempotencyKey(),
            disposition: { kind: "registered" },
            result: {
              managed_authority: authority,
              relay_project: { relay_project_ref: authority.relay_project_ref },
            },
          }),
        );
      },
    });
    expect(result.result?.managed_authority).toEqual(authority);
  });
  it("fails closed when an older Relay omits authority and does not retry", async () => {
    let calls = 0;
    await expect(
      registerRelayHostConnection({
        ...input(),
        fetch: () => {
          calls++;
          return Promise.resolve(
            Response.json({
              command_id: createIdempotencyKey(),
              disposition: { kind: "registered" },
              result: {},
            }),
          );
        },
      }),
    ).rejects.toThrow("Relay does not support managed Host authority");
    expect(calls).toBe(1);
  });
  it("rejects mixed bootstrap authority before HTTP and does not label input errors as network failures", async () => {
    await expect(
      registerRelayHostConnection({
        ...input(),
        accountHandoffToken: "legacy",
        fetch: () => Promise.reject(new Error("must not call transport")),
      }),
    ).rejects.toThrow("Managed Host authority input is invalid");
  });
  it("rejects secret-bearing or malformed authority projection", async () => {
    await expect(
      registerRelayHostConnection({
        ...input(),
        fetch: () =>
          Promise.resolve(
            Response.json({
              command_id: createIdempotencyKey(),
              disposition: { kind: "registered" },
              result: { managed_authority: { api_key: "not-allowed" } },
            }),
          ),
      }),
    ).rejects.toThrow("Managed Host authority response is invalid");
  });
});
