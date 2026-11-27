import { expect, it } from "vitest";
import {
  createIdempotencyKey,
  createPrefixedId,
  createProjectId,
  ID_PREFIXES,
} from "@tutti/shared/ids";
import { TuttiApiError, type ManagedProjectPreparation } from "@tutti/api-client";
import {
  managedProjectEntryUrl,
  managedProjectError,
  managedRecoveryRequest,
  parseManagedProjectEntry,
} from "./managed-project-entry.js";

function fixture(): ManagedProjectPreparation {
  const request = createIdempotencyKey(),
    project = createProjectId();
  return {
    relay_origin: "https://tutti.example.test",
    draft: {
      request_ref: request,
      project_id: project,
      workspace_path: "/private/project",
      display_name: "试用项目",
      surface: "feishu",

      state: "awaiting_authorization",
      expires_at: "2026-09-14T00:10:00.000Z",
    },
    preparation: {
      request_ref: request,
      project_id: project,
      surface: "feishu",

      installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
      installation_secret_hash: `sha256:${"a".repeat(64)}`,
      host_registration_secret_hash: `sha256:${"b".repeat(64)}`,
      handoff_token_hash: `sha256:${"c".repeat(64)}`,
      trial_consent: "trial-project-v1",
      expires_before: "2026-09-14T00:10:00.000Z",
    },
  };
}
it("puts only bounded hash preparation and the display label in a fixed-origin fragment", () => {
  const input = fixture(),
    url = new URL(managedProjectEntryUrl(input));
  expect(url.pathname).toBe("/account/managed-project");
  expect(url.search).toBe("");
  expect(url.href).not.toContain("/private/project");
  expect(parseManagedProjectEntry(url.hash)).toEqual({
    version: 2,
    display_name: "试用项目",
    preparation: input.preparation,
  });
  expect(managedRecoveryRequest(`#managed_request=${input.draft.request_ref}`)).toBe(
    input.draft.request_ref,
  );
  expect(
    managedRecoveryRequest(
      `#managed_request=${input.draft.request_ref}&callback=https://evil.test`,
    ),
  ).toBeNull();
});
it("rejects proofs, unknown fields, external callbacks, commercial consent and invalid origins", () => {
  const input = fixture(),
    base = { version: 2, display_name: "Trial", preparation: input.preparation };
  for (const value of [
    { ...base, version: 1, preparation: { ...base.preparation, tier: "light" } },
    { ...base, preparation: { ...base.preparation, tier: "light" } },
    { ...base, callback: "https://evil.test" },
    { ...base, preparation: { ...base.preparation, installation_secret: "x".repeat(43) } },
    { ...base, preparation: { ...base.preparation, trial_consent: "commercial" } },
    { ...base, preparation: { ...base.preparation, expires_before: "2026-99-14T00:10:00.000Z" } },
  ])
    expect(
      parseManagedProjectEntry(`#trial=${encodeURIComponent(JSON.stringify(value))}`),
    ).toBeNull();
  for (const origin of [
    "https://user:pass@tutti.example.test",
    "http://evil.test",
    "https://tutti.example.test/redirect",
    "https://tutti.example.test?to=evil",
  ])
    expect(() => managedProjectEntryUrl({ ...input, relay_origin: origin })).toThrow();
  for (const fragment of ["", "#trial=%xx", `#trial=${"x".repeat(9000)}`])
    expect(parseManagedProjectEntry(fragment)).toBeNull();
});
it("shows only fixed diagnostic codes and IDs rather than upstream raw messages", () => {
  const error = new TuttiApiError({
    message: "SECRET response body",
    code: "fresh_authentication_required",
    statusCode: 403,
    retryable: false,
    requestId: "treq_fixture",
  });
  expect(managedProjectError(error)).toContain("unavailable right now");
  expect(managedProjectError(error)).not.toContain("Sign in again");
  expect(managedProjectError(error)).not.toContain("HTTP");
  expect(managedProjectError(error)).not.toContain("SECRET");
});
