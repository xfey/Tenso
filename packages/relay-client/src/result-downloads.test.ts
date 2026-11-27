import { expect, it, vi } from "vitest";
import { createProjectId, createRelayProjectRef, createHostConnectionRef } from "@tutti/shared/ids";
import { resolveRelayResultDownload } from "./result-downloads.js";
const body = {
  project_identity: { source: "git_config" as const, project_id: createProjectId() },
  relay_project_ref: createRelayProjectRef(),
  host_connection_ref: createHostConnectionRef(),
  host_auth: { kind: "host_registration_secret_v1" as const, secret: "private-host-secret" },
  file: { blob_oid: "a".repeat(40), size_bytes: 1, file_name: "report.txt" },
};
it("keeps the Host secret in the control body and rejects redirects/unsafe destinations", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    new Response(
      JSON.stringify({
        status: "ready",
        url: "https://objects.example/private",
        expires_at: "2026-10-15T08:00:00Z",
      }),
    ),
  );
  expect(
    (await resolveRelayResultDownload({ relayUrl: "https://relay.example", body, fetch })).status,
  ).toBe("ready");
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: "error", method: "POST" });
  expect((fetch.mock.calls[0]?.[0] as URL).href).not.toContain(body.host_auth.secret);
  for (const url of [
    "http://objects.example/private",
    "https://user:password@objects.example/private",
  ]) {
    fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "ready", url, expires_at: "2026-10-15T08:00:00Z" })),
    );
    await expect(
      resolveRelayResultDownload({ relayUrl: "https://relay.example", body, fetch }),
    ).rejects.toThrow("result_download_unavailable");
  }
});
it("bounds control responses and redacts transport failures", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("x".repeat(33000)))
    .mockRejectedValueOnce(new Error("private-host-secret"));
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(
      resolveRelayResultDownload({ relayUrl: "https://relay.example", body, fetch }),
    ).rejects.toThrow("result_download_unavailable");
});
