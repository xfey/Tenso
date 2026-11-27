import {
  createHostConnectionRef,
  createIdempotencyKey,
  createMessageId,
  createProjectId,
  createRelayProjectRef,
} from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  archiveRelayProject,
  deliverRelayPlatformOutbound,
  readRelayProjectMembershipState,
  RelayHostControlClientError,
  refreshRelayJoinToken,
  registerRelayHostConnection,
  type RelayHostControlFetch,
} from "./host-control.js";

describe("relay host-control client", () => {
  describe.each([
    "integration_development_bot_v1",
    "feishu_supporting_reads_v1",
    "request_status_v1",
  ] as const)("%s capability", (key) => {
    it.each([true, false, undefined])(
      "advertises support only when explicitly enabled (%s)",
      async (capability) => {
        const commandId = createIdempotencyKey();
        let sentCapabilities: Record<string, unknown> | undefined;
        await registerRelayHostConnection({
          relayUrl: "http://127.0.0.1:4370",
          projectId: createProjectId(),
          hostRegistrationSecret: "host-secret",
          displayName: "Example",
          serverVersion: "0.0.0",
          commandId,
          capabilities: capability === undefined ? {} : { [key]: capability },
          fetch: (_input, init) => {
            if (typeof init?.body !== "string") throw new Error("expected JSON request body");
            const body = JSON.parse(init.body) as {
              payload: { host: { capabilities: Record<string, unknown> } };
            };
            sentCapabilities = body.payload.host.capabilities;
            return Promise.resolve(
              Response.json({
                command_id: commandId,
                disposition: { kind: "interrupted", retry_with_new_command_id: true },
              }),
            );
          },
        });
        expect(sentCapabilities).toBeDefined();
        if (capability === true) {
          expect(sentCapabilities?.[key]).toBe(true);
        } else {
          expect(sentCapabilities).not.toHaveProperty(key);
        }
      },
    );
  });

  it("posts a host registration command envelope and returns the Relay response", async () => {
    const commandId = createIdempotencyKey();
    const projectId = createProjectId();
    const relayProjectRef = createRelayProjectRef();
    let requestBody: unknown;
    const fetchImpl: RelayHostControlFetch = (input, init) => {
      expect(String(input)).toBe("http://127.0.0.1:4370/host-control/v1/host-connections");
      if (typeof init?.body !== "string") {
        throw new Error("expected JSON request body");
      }
      requestBody = JSON.parse(init.body) as unknown;

      return Promise.resolve(
        new Response(
          JSON.stringify({
            command_id: commandId,
            disposition: { kind: "registered" },
            result: {
              relay_project: {
                relay_project_ref: relayProjectRef,
                display_name: "Example",
                host_status: "online",
              },
              host_connection: {
                host_connection_ref: "host_connection_01ARZ3NDEKTSV4RRFFQ69G5FAV",
                relay_project_ref: relayProjectRef,
                status: "registered",
                heartbeat_interval_ms: 15000,
                tunnel_url: "ws://127.0.0.1:4370/host-control/v1/tunnel",
                connected_at: "2026-05-12T00:00:00.000Z",
              },
              join_token: {
                join_url: "http://127.0.0.1:4370/join/visible-token",
                expires_at: "2026-05-13T00:00:00.000Z",
                reusable: true,
                state: "active",
                visibility: "visible_once",
              },
              host_connection_token: "host-connection-token",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const response = await registerRelayHostConnection({
      relayUrl: "http://127.0.0.1:4370",
      projectId,
      hostRegistrationSecret: "host-secret",
      displayName: "Example",
      serverVersion: "0.0.0",
      commandId,
      issuedAt: new Date("2026-05-12T00:00:00.000Z"),
      joinToken: { mode: "rotate" },
      fetch: fetchImpl,
    });

    expect(requestBody).toMatchObject({
      command_id: commandId,
      issued_at: "2026-05-12T00:00:00.000Z",
      payload: {
        project_identity: {
          source: "git_config",
          project_id: projectId,
        },
        host_auth: {
          kind: "host_registration_secret_v1",
          secret: "host-secret",
        },
        host: {
          capabilities: {
            integration_source_ingestion_v1: false,
          },
        },
        join_token: {
          mode: "rotate",
        },
      },
    });
    expect(response.result?.join_token?.join_url).toBe("http://127.0.0.1:4370/join/visible-token");
  });

  it("classifies fetch failures as Relay unavailable without exposing host secret", async () => {
    await expect(
      registerRelayHostConnection({
        relayUrl: "http://127.0.0.1:4370",
        projectId: createProjectId(),
        hostRegistrationSecret: "host_registration_secret=plain-secret",
        displayName: "Example",
        serverVersion: "0.0.0",
        fetch: () => Promise.reject(new Error("network down")),
      }),
    ).rejects.toMatchObject({
      code: "relay_unavailable",
      retryable: true,
    });
  });

  it("serializes the Feishu Owner account handoff only in host registration", async () => {
    const commandId = createIdempotencyKey();
    const projectId = createProjectId();
    let requestBody: unknown;
    await registerRelayHostConnection({
      relayUrl: "http://127.0.0.1:4370",
      projectId,
      hostRegistrationSecret: "host-secret",
      displayName: "Feishu Project",
      serverVersion: "0.0.0",
      commandId,
      surfaceProfile: { kind: "feishu", version: 1 },
      accountHandoffToken: "a".repeat(43),
      fetch: (_input, init) => {
        if (typeof init?.body !== "string") {
          throw new Error("expected JSON request body");
        }
        requestBody = JSON.parse(init.body) as unknown;
        return Promise.resolve(
          Response.json({
            command_id: commandId,
            disposition: { kind: "interrupted", retry_with_new_command_id: true },
          }),
        );
      },
    });

    expect(requestBody).toMatchObject({
      payload: {
        surface_profile: { kind: "feishu", version: 1 },
        owner_bootstrap: {
          kind: "local_console_account_handoff_v1",
          account_handoff_token: "a".repeat(43),
        },
      },
    });
  });

  it("propagates external cancellation to an in-flight host registration", async () => {
    const controller = new AbortController();
    let requestAborted = false;
    const registration = registerRelayHostConnection({
      relayUrl: "http://127.0.0.1:4370",
      projectId: createProjectId(),
      hostRegistrationSecret: "host-secret",
      displayName: "Example",
      serverVersion: "0.0.0",
      signal: controller.signal,
      fetch: (_input, init) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              requestAborted = true;
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      },
    });

    controller.abort();

    await expect(registration).rejects.toMatchObject({
      code: "relay_unavailable",
      retryable: true,
    });
    expect(requestAborted).toBe(true);
  });

  it("refreshes a join token for the current host connection", async () => {
    const projectId = createProjectId();
    const relayProjectRef = createRelayProjectRef();
    let requestBody: unknown;
    const fetchImpl: RelayHostControlFetch = (input, init) => {
      expect(String(input)).toBe("http://127.0.0.1:4370/host-control/v1/join-token");
      if (typeof init?.body !== "string") {
        throw new Error("expected JSON request body");
      }
      requestBody = JSON.parse(init.body) as unknown;

      return Promise.resolve(
        new Response(
          JSON.stringify({
            join_token: {
              join_url: "http://127.0.0.1:4370/join/fresh-token",
              expires_at: "2026-05-13T00:00:00.000Z",
              reusable: true,
              state: "active",
              visibility: "visible_once",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const response = await refreshRelayJoinToken({
      relayUrl: "http://127.0.0.1:4370",
      projectId,
      relayProjectRef,
      hostConnectionRef: "host_connection_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      hostRegistrationSecret: "host-secret",
      joinToken: { mode: "rotate" },
      fetch: fetchImpl,
    });

    expect(requestBody).toMatchObject({
      project_identity: {
        source: "git_config",
        project_id: projectId,
      },
      host_auth: {
        kind: "host_registration_secret_v1",
        secret: "host-secret",
      },
      relay_project_ref: relayProjectRef,
      host_connection_ref: "host_connection_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      join_token: {
        mode: "rotate",
      },
    });
    expect(response.join_token.join_url).toBe("http://127.0.0.1:4370/join/fresh-token");
  });

  it("archives a Relay project with a secret-bearing command envelope", async () => {
    const commandId = createIdempotencyKey();
    const projectId = createProjectId();
    const relayProjectRef = createRelayProjectRef();
    let requestBody: unknown;
    const response = await archiveRelayProject({
      relayUrl: "http://127.0.0.1:4370",
      projectId,
      relayProjectRef,
      hostRegistrationSecret: "host-secret",
      commandId,
      issuedAt: new Date("2026-07-17T00:00:00.000Z"),
      fetch: (input, init) => {
        expect(String(input)).toBe("http://127.0.0.1:4370/host-control/v1/projects/archive");
        if (typeof init?.body !== "string") {
          throw new Error("expected JSON request body");
        }
        requestBody = JSON.parse(init.body) as unknown;
        return Promise.resolve(
          Response.json({ command_id: commandId, disposition: { kind: "archived" } }),
        );
      },
    });

    expect(requestBody).toEqual({
      command_id: commandId,
      issued_at: "2026-07-17T00:00:00.000Z",
      payload: {
        project_identity: { source: "git_config", project_id: projectId },
        relay_project_ref: relayProjectRef,
        host_auth: { kind: "host_registration_secret_v1", secret: "host-secret" },
      },
    });
    expect(response.disposition).toEqual({ kind: "archived" });
  });

  it.each(["empty", "established"] as const)(
    "reads the Relay project membership state as %s",
    async (membershipState) => {
      const projectId = createProjectId();
      const relayProjectRef = createRelayProjectRef();
      const hostConnectionRef = createHostConnectionRef();
      let requestBody: unknown;

      const response = await readRelayProjectMembershipState({
        relayUrl: "http://127.0.0.1:4370",
        projectId,
        relayProjectRef,
        hostConnectionRef,
        hostRegistrationSecret: "host-secret",
        fetch: (input, init) => {
          expect(String(input)).toBe(
            "http://127.0.0.1:4370/host-control/v1/projects/membership-state",
          );
          if (typeof init?.body !== "string") {
            throw new Error("expected JSON request body");
          }
          requestBody = JSON.parse(init.body) as unknown;
          return Promise.resolve(Response.json({ membership_state: membershipState }));
        },
      });

      expect(requestBody).toEqual({
        project_identity: { source: "git_config", project_id: projectId },
        host_auth: { kind: "host_registration_secret_v1", secret: "host-secret" },
        relay_project_ref: relayProjectRef,
        host_connection_ref: hostConnectionRef,
      });
      expect(response).toEqual({ membership_state: membershipState });
    },
  );

  it.each([{}, { membership_state: "unknown" }, { membership_state: "empty", member_count: 0 }])(
    "rejects an invalid Relay project membership state response %#",
    async (body) => {
      await expect(
        readRelayProjectMembershipState({
          relayUrl: "http://127.0.0.1:4370",
          projectId: createProjectId(),
          relayProjectRef: createRelayProjectRef(),
          hostConnectionRef: createHostConnectionRef(),
          hostRegistrationSecret: "host_registration_secret=plain-secret",
          fetch: () => Promise.resolve(Response.json(body)),
        }),
      ).rejects.toMatchObject({
        code: "relay_registration_failed",
        message: "Relay project membership state response is invalid",
        retryable: false,
      });
    },
  );

  it("redacts membership-state transport failures from host credentials", async () => {
    let caught: unknown;
    try {
      await readRelayProjectMembershipState({
        relayUrl: "http://127.0.0.1:4370",
        projectId: createProjectId(),
        relayProjectRef: createRelayProjectRef(),
        hostConnectionRef: createHostConnectionRef(),
        hostRegistrationSecret: "host_registration_secret=plain-secret",
        fetch: () => Promise.reject(new Error("plain-secret")),
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RelayHostControlClientError);
    expect(String(caught)).not.toContain("plain-secret");
  });

  it.each([
    { disposition: { kind: "archived" } },
    { command_id: createIdempotencyKey(), disposition: { kind: "interrupted" } },
    {
      command_id: createIdempotencyKey(),
      disposition: { kind: "interrupted", retry_with_new_command_id: false },
    },
  ])("rejects an invalid Relay project archive response %#", async (responseBody) => {
    await expect(
      archiveRelayProject({
        relayUrl: "http://127.0.0.1:4370",
        projectId: createProjectId(),
        relayProjectRef: createRelayProjectRef(),
        hostRegistrationSecret: "host-secret",
        fetch: () => Promise.resolve(Response.json(responseBody)),
      }),
    ).rejects.toMatchObject({
      code: "relay_registration_failed",
      retryable: false,
    });
  });

  it("classifies non-2xx responses as registration failures without replaying body secrets", async () => {
    let caught: unknown;
    try {
      await registerRelayHostConnection({
        relayUrl: "http://127.0.0.1:4370",
        projectId: createProjectId(),
        hostRegistrationSecret: "host-secret",
        displayName: "Example",
        serverVersion: "0.0.0",
        fetch: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                error: {
                  code: "forbidden",
                  message: "host_registration_secret=plain-secret",
                  retryable: false,
                },
              }),
              { status: 403, headers: { "content-type": "application/json" } },
            ),
          ),
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RelayHostControlClientError);
    expect(caught).toMatchObject({
      code: "relay_registration_failed",
      statusCode: 403,
      relayErrorCode: "forbidden",
    });
    expect(caught instanceof Error ? caught.message : "").not.toContain("plain-secret");
  });

  it("submits a bounded platform outbound intent with Host control authority", async () => {
    const projectId = createProjectId();
    const relayProjectRef = createRelayProjectRef();
    const hostConnectionRef = createHostConnectionRef();
    const intent = {
      protocol_version: 1 as const,
      intent_ref: createIdempotencyKey(),
      relay_project_ref: relayProjectRef,
      installation: { platform: "feishu", installation_ref: "installation_fixture" },
      binding_ref: "binding_fixture",
      canonical_message_ref: createMessageId(),
      trigger_message_ref: createMessageId(),
      content: { kind: "text" as const, text: "A trusted answer." },
      created_at: "2026-08-27T00:00:00.000Z",
      attempt: 1,
    };
    let requestBody: unknown;
    const response = await deliverRelayPlatformOutbound({
      relayUrl: "https://relay.example",
      projectId,
      relayProjectRef,
      hostConnectionRef,
      hostRegistrationSecret: "host-registration-private-secret",
      intent,
      fetch: (input, init) => {
        expect(String(input)).toBe("https://relay.example/host-control/v1/platform-outbound");
        if (typeof init?.body !== "string") {
          throw new TypeError("Expected JSON request body");
        }
        requestBody = JSON.parse(init.body) as unknown;
        return Promise.resolve(
          Response.json({
            protocol_version: 1,
            disposition: { kind: "accepted", delivery_ref: "delivery_fixture" },
          }),
        );
      },
    });

    expect(response).toEqual({
      protocol_version: 1,
      disposition: { kind: "accepted", delivery_ref: "delivery_fixture" },
    });
    expect(requestBody).toEqual({
      project_identity: { source: "git_config", project_id: projectId },
      host_auth: {
        kind: "host_registration_secret_v1",
        secret: "host-registration-private-secret",
      },
      relay_project_ref: relayProjectRef,
      host_connection_ref: hostConnectionRef,
      intent,
    });
  });

  it("does not replay Relay platform-outbound response bodies or Host secrets in errors", async () => {
    const options = {
      relayUrl: "https://relay.example",
      projectId: createProjectId(),
      relayProjectRef: createRelayProjectRef(),
      hostConnectionRef: createHostConnectionRef(),
      hostRegistrationSecret: "host-registration-private-secret",
      intent: {
        protocol_version: 1 as const,
        intent_ref: createIdempotencyKey(),
        relay_project_ref: createRelayProjectRef(),
        installation: { platform: "feishu", installation_ref: "installation_fixture" },
        binding_ref: "binding_fixture",
        canonical_message_ref: createMessageId(),
        trigger_message_ref: createMessageId(),
        content: { kind: "text" as const, text: "private model response" },
        created_at: "2026-08-27T00:00:00.000Z",
        attempt: 1,
      },
      fetch: () =>
        Promise.resolve(
          new Response("private model response host-registration-private-secret", {
            status: 503,
          }),
        ),
    };
    options.intent.relay_project_ref = options.relayProjectRef;
    let caught: unknown;
    try {
      await deliverRelayPlatformOutbound(options);
    } catch (error) {
      caught = error;
    }
    const serialized = String(caught);
    expect(caught).toMatchObject({ code: "relay_unavailable", retryable: true, statusCode: 503 });
    expect(serialized).not.toContain("private model response");
    expect(serialized).not.toContain("host-registration-private-secret");
  });
});
