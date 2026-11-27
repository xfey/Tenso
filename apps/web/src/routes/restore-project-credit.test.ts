import { expect, it, vi } from "vitest";
import {
  createIdempotencyKey,
  createProjectId,
  createRelayProjectRef,
  createPrefixedId,
  ID_PREFIXES,
} from "@tutti/shared/ids";
import { TuttiApiError } from "@tutti/api-client";
import type {
  LocalConsoleApiClient,
  LocalConsoleProject,
  ManagedProjectPreparation,
} from "@tutti/api-client";
import {
  creditRestoreRequestEnded,
  restoreProjectCredit,
  type CreditRestoreRequest,
} from "./restore-project-credit.js";

function fixture() {
  const project: LocalConsoleProject = {
    project_id: createProjectId(),
    display_name: "Notes",
    workspace_path: "/tmp/notes",
    surface_profile: { kind: "standalone", version: 1 },
    status: "online",
    provider_status: "managed",
    relay_origin: "https://relay.test",
    relay_project_ref: createRelayProjectRef(),
  };
  const request: CreditRestoreRequest = {
    input: {
      request_ref: createIdempotencyKey(),
      existing_project_id: project.project_id,
      workspace_path: project.workspace_path,
      display_name: project.display_name,
      surface: "standalone",
    },
    prepared: false,
  };
  let current: ManagedProjectPreparation = {
    relay_origin: project.relay_origin!,
    draft: {
      ...request.input,
      project_id: project.project_id,
      state: "awaiting_authorization",
      expires_at: "2026-10-15T00:00:00.000Z",
    },
    preparation: {
      request_ref: request.input.request_ref,
      project_id: project.project_id,
      surface: "standalone",
      existing_relay_project_ref: project.relay_project_ref!,
      installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
      installation_secret_hash: `sha256:${"a".repeat(64)}`,
      host_registration_secret_hash: `sha256:${"b".repeat(64)}`,
      handoff_token_hash: `sha256:${"c".repeat(64)}`,
      trial_consent: "trial-project-v1",
      expires_before: "2026-10-15T00:00:00.000Z",
    },
  };
  const client = {
    prepareManagedProject: vi.fn(() => Promise.resolve(current)),
    readManagedProject: vi.fn(() => Promise.resolve(current)),
    authorizeManagedProject: vi.fn(() =>
      Promise.resolve((current = { ...current, draft: { ...current.draft, state: "prepared" } })),
    ),
    reconcileManagedProject: vi.fn(() => Promise.resolve(current)),
    validateManagedProject: vi.fn(() =>
      Promise.resolve((current = { ...current, draft: { ...current.draft, state: "validated" } })),
    ),
    launchManagedProject: vi.fn(() => {
      current = { ...current, draft: { ...current.draft, state: "registered" } };
      return Promise.resolve({ project, project_created: false });
    }),
  };
  const options = {
    client: client as unknown as LocalConsoleApiClient,
    request,
    project,
    signal: new AbortController().signal,
    onPrepared: vi.fn(),
  };
  return { options, client, request, current };
}

it("restores the same project through explicit authorization, independent validation and one launch", async () => {
  const f = fixture();
  await restoreProjectCredit(f.options);
  expect(f.client.authorizeManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.validateManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.launchManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.prepareManagedProject.mock.invocationCallOrder[0]).toBeLessThan(
    f.client.authorizeManagedProject.mock.invocationCallOrder[0]!,
  );
  expect(f.client.validateManagedProject.mock.invocationCallOrder[0]).toBeLessThan(
    f.client.launchManagedProject.mock.invocationCallOrder[0]!,
  );
});

it("keeps the request after response loss and resumes only on another explicit click", async () => {
  const f = fixture();
  f.client.launchManagedProject.mockRejectedValueOnce(new Error("response lost"));
  await expect(restoreProjectCredit(f.options)).rejects.toThrow("response lost");
  expect(f.client.launchManagedProject).toHaveBeenCalledTimes(1);
  await restoreProjectCredit(f.options);
  expect(f.client.readManagedProject).toHaveBeenCalledWith(
    f.request.input.request_ref,
    expect.any(AbortSignal),
  );
  expect(f.client.prepareManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.authorizeManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.validateManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.launchManagedProject).toHaveBeenCalledTimes(2);
});

it("does not validate or launch when Owner authorization is denied", async () => {
  const f = fixture();
  f.client.authorizeManagedProject.mockRejectedValueOnce(new Error("owner required"));
  await expect(restoreProjectCredit(f.options)).rejects.toThrow("owner required");
  expect(f.client.validateManagedProject).not.toHaveBeenCalled();
  expect(f.client.launchManagedProject).not.toHaveBeenCalled();
});

it("rejects a prepared draft for another target before authorizing", async () => {
  const f = fixture();
  f.current.preparation.existing_relay_project_ref = createRelayProjectRef();
  await expect(restoreProjectCredit(f.options)).rejects.toHaveProperty(
    "code",
    "managed_preparation_mismatch",
  );
  expect(f.client.authorizeManagedProject).not.toHaveBeenCalled();
});

it("retains uncertain and busy requests, but permits a new explicit attempt after a definitive refusal", () => {
  const error = (code: string) =>
    new TuttiApiError({ code, statusCode: 409, message: code, retryable: false });
  for (const code of [
    "managed_validation_failed",
    "managed_preparation_expired",
    "managed_preparation_revoked",
  ])
    expect(creditRestoreRequestEnded(error(code))).toBe(true);
  for (const code of [
    "model_access_busy",
    "managed_validation_unknown",
    "network_error",
    "unauthorized",
  ])
    expect(creditRestoreRequestEnded(error(code))).toBe(false);
  expect(creditRestoreRequestEnded(new Error("response lost"))).toBe(false);
});
