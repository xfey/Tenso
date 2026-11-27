import { describe, expect, it, vi } from "vitest";
import { createHostConnectionRef, createProjectId, createRelayProjectRef } from "@tutti/shared/ids";
import { requestExternalReferences } from "./external-references.js";

const body = {
  project_identity: { source: "git_config" as const, project_id: createProjectId() },
  host_auth: { kind: "host_registration_secret_v1" as const, secret: "private-host-secret" },
  relay_project_ref: createRelayProjectRef(),
  host_connection_ref: createHostConnectionRef(),
  request_ref: `eref_${"a".repeat(32)}`,
  action: "list" as const,
};
describe("external Reference Host transport", () => {
  it("validates status responses and propagates cancellation to the fixed transport", async () => {
    const status = {
      authorization_ref: `ref_auth_${"a".repeat(32)}`,
      profile: "docx",
      status: "pending",
      expires_at: new Date().toISOString(),
    };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(status));
    const controller = new AbortController();
    const request = () =>
      requestExternalReferences({
        relayUrl: "https://relay.test",
        body: {
          ...body,
          action: "authorization_status",
          authorization_ref: status.authorization_ref,
        },
        signal: controller.signal,
        fetchImpl,
      });
    expect(await request()).toEqual(status);
    const signal = fetchImpl.mock.calls[0]![1]!.signal!;
    controller.abort();
    expect(signal.aborted).toBe(true);
    fetchImpl.mockResolvedValueOnce(Response.json({ ...status, access_token: "private" }));
    await expect(request()).rejects.toThrow("reference_transport_invalid_response");
  });
  it("passes only exact resolve/read challenges through the Host boundary", async () => {
    const result = {
      kind: "authorization_required",
      authorization: {
        authorization_ref: `ref_auth_${"a".repeat(32)}`,
        profile: "docx",
        status: "pending",
        expires_at: new Date().toISOString(),
      },
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json(result)));
    const resolve = {
      ...body,
      action: "resolve" as const,
      document_url: "https://feishu.cn/wiki/Node",
    };
    expect(
      await requestExternalReferences({ relayUrl: "https://relay.test", body: resolve, fetchImpl }),
    ).toEqual(result);
    await expect(
      requestExternalReferences({ relayUrl: "https://relay.test", body, fetchImpl }),
    ).rejects.toThrow();
    fetchImpl.mockResolvedValueOnce(Response.json({ ...result, locator: "private" }));
    await expect(
      requestExternalReferences({ relayUrl: "https://relay.test", body: resolve, fetchImpl }),
    ).rejects.toThrow();
  });
  it("uses a fixed path and rejects private or oversized response fields", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ can_register: true, items: [] }));
    const request = () =>
      requestExternalReferences({
        relayUrl: "https://relay.example.test/ignored",
        body,
        fetchImpl,
      });
    expect(await request()).toEqual({ can_register: true, items: [] });
    expect(fetchImpl.mock.calls[0]?.[0]).toEqual(
      new URL("https://relay.example.test/host-control/v1/external-references"),
    );
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ method: "POST", redirect: "error" });
    fetchImpl.mockResolvedValueOnce(
      Response.json({ can_register: true, items: [], access_token: "must-not-return" }),
    );
    await expect(request()).rejects.toThrow("reference_transport_invalid_response");
    fetchImpl.mockResolvedValueOnce(new Response("x".repeat(512 * 1024 + 1)));
    await expect(request()).rejects.toThrow("reference_transport_invalid_response");
  });
  it("preserves safe platform reasons and never echoes raw transport errors", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { reason_code: "feishu_external_group_resource_unsupported" },
          { status: 403 },
        ),
      )
      .mockRejectedValueOnce(new Error("https://private.example/token=private-host-secret"));
    const request = () =>
      requestExternalReferences({ relayUrl: "https://relay.example.test", body, fetchImpl });
    await expect(request()).rejects.toThrow("feishu_external_group_resource_unsupported");
    await expect(request()).rejects.toThrow("reference_transport_unavailable");
  });
});
