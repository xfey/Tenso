import { expect, it, vi } from "vitest";
import {
  TuttiApiError,
  type LocalConsoleLaunchResult,
  type ManagedProjectPreparation,
} from "@tutti/api-client";
import { startManagedProject } from "./managed-project-start.js";

function fixture(state: ManagedProjectPreparation["draft"]["state"] = "prepared") {
  const prepared: ManagedProjectPreparation = {
    draft: {
      request_ref: "request",
      project_id: "project",
      surface: "feishu",
      display_name: "Test",
      workspace_path: "/local/project",
      state,
      expires_at: new Date(Date.now() + 600000).toISOString(),
    },
    relay_origin: "https://relay.test",
    preparation: {
      request_ref: "request",
      project_id: "project",
      surface: "feishu",
      installation_ref: "installation",
      installation_secret_hash: "hash",
      handoff_token_hash: "hash",
      host_registration_secret_hash: "hash",
      trial_consent: "trial-project-v1",
    },
  };
  const client = {
    reconcileManagedProject: vi.fn(() => Promise.resolve(prepared)),
    validateManagedProject: vi.fn(() =>
      Promise.resolve({
        ...prepared,
        draft: { ...prepared.draft, state: "validated" as const },
      }),
    ),
    launchManagedProject: vi.fn(() =>
      Promise.resolve({ project_created: true } as LocalConsoleLaunchResult),
    ),
  };
  const controller = new AbortController();
  const options = {
    client,
    prepared,
    signal: controller.signal,
    onStage: vi.fn(),
    onRead: vi.fn(),
  };
  return { ...options, options, controller };
}
const waiting = () =>
  new TuttiApiError({
    code: "authority_target_not_found",
    statusCode: 404,
    message: "not ready",
    retryable: false,
  });

it("reads independent native proof, then validates and launches exactly once", async () => {
  const f = fixture();
  await startManagedProject(f.options);
  expect(f.client.reconcileManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.validateManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.launchManagedProject).toHaveBeenCalledTimes(1);
  expect(f.onStage.mock.calls.flat()).toEqual(["checking", "validating", "launching"]);
});

it.each(["validation_unknown", "validation_failed"] as const)(
  "does not retry %s",
  async (state) => {
    const f = fixture(state);
    await expect(startManagedProject(f.options)).rejects.toHaveProperty("code", `managed_${state}`);
    expect(f.client.validateManagedProject).not.toHaveBeenCalled();
    expect(f.client.launchManagedProject).not.toHaveBeenCalled();
  },
);

it("rejects a mismatched native target and never launches after cancelled late readback", async () => {
  const f = fixture();
  f.client.reconcileManagedProject.mockResolvedValueOnce({
    ...f.prepared,
    draft: { ...f.prepared.draft, project_id: "other" },
  });
  await expect(startManagedProject(f.options)).rejects.toHaveProperty(
    "code",
    "managed_preparation_mismatch",
  );
  f.client.reconcileManagedProject.mockImplementationOnce(() => {
    f.controller.abort();
    return Promise.resolve(f.prepared);
  });
  await expect(startManagedProject(f.options)).rejects.toThrow();
  expect(f.client.validateManagedProject).not.toHaveBeenCalled();
  expect(f.client.launchManagedProject).not.toHaveBeenCalled();
});

it("surfaces absent authority immediately without polling or launching", async () => {
  const f = fixture();
  f.client.reconcileManagedProject.mockRejectedValue(waiting());
  await expect(startManagedProject(f.options)).rejects.toHaveProperty(
    "code",
    "authority_target_not_found",
  );
  expect(f.client.reconcileManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.launchManagedProject).not.toHaveBeenCalled();
});

it("does not replay a lost launch response, and explicit registered recovery skips validation", async () => {
  const f = fixture("registered");
  f.client.launchManagedProject.mockRejectedValue(new Error("lost response"));
  await expect(startManagedProject(f.options)).rejects.toThrow("lost response");
  expect(f.client.launchManagedProject).toHaveBeenCalledTimes(1);
  expect(f.client.validateManagedProject).not.toHaveBeenCalled();
});
