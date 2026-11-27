import { expect, it, vi } from "vitest";
import {
  createEventRef,
  createProjectId,
  createRelayProjectRef,
  createHostConnectionRef,
} from "@tutti/shared/ids";
import { reportRuntimeDiagnostics } from "./runtime-diagnostics.js";

it("sends bounded authenticated diagnostics without following redirects or accepting unrelated acknowledgements", async () => {
  const ref = createEventRef();
  const body = {
    project_identity: { source: "git_config" as const, project_id: createProjectId() },
    relay_project_ref: createRelayProjectRef(),
    host_connection_ref: createHostConnectionRef(),
    host_auth: { kind: "host_registration_secret_v1" as const, secret: "private-host-secret" },
    reports: [
      {
        diagnostic_ref: ref,
        occurred_at: "2026-10-20T00:00:00Z",
        component: "control-plane" as const,
        facts: { error_name: "Error", error_code: "provider_request_rejected" },
      },
    ],
  };
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ accepted: [ref] })));
  const call = () =>
    reportRuntimeDiagnostics({ relayUrl: "https://relay.example", body, fetchImpl });
  await expect(call()).resolves.toEqual([ref]);
  expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ method: "POST", redirect: "error" });
  expect((fetchImpl.mock.calls[0]?.[0] as URL).href).not.toContain(body.host_auth.secret);
  for (const reply of [
    new Response(JSON.stringify({ accepted: [createEventRef()] })),
    new Response("x".repeat(4097)),
    new Response(JSON.stringify({ accepted: [ref], unexpected: true })),
    new Response("offline", { status: 503 }),
  ]) {
    fetchImpl.mockResolvedValueOnce(reply);
    await expect(call()).rejects.toThrow();
  }
});
