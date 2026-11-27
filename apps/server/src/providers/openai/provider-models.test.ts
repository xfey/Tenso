import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId, type ProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { resolveOpenAiCredentialPath, writeOpenAiApiKeyCredential } from "./credential-store.js";
import {
  getProjectProviderConfigPath,
  readProjectOpenAiProviderConfig,
  writeProjectOpenAiProviderConfig,
} from "./provider-config.js";
import { discoverProjectOpenAiModels, updateProjectOpenAiDefaultModel } from "./provider-models.js";

async function withConfiguredProvider<T>(
  operation: (fixture: { tuttiHome: string; projectId: ProjectId }) => Promise<T>,
): Promise<T> {
  const tuttiHome = mkdtempSync(join(tmpdir(), "tutti-provider-models-"));
  const projectId = createProjectId();
  writeOpenAiApiKeyCredential({
    tuttiHome,
    projectId,
    credentialRef: "cred_project",
    apiKey: "sk-proj-ABCDEFGHIJKLSECRET",
    now: () => new Date("2026-08-17T00:00:00.000Z"),
  });
  writeProjectOpenAiProviderConfig(tuttiHome, projectId, {
    provider: "openai",
    auth_kind: "api_key",
    credential_ref: "cred_project",
    redacted_key: "sk-proj...CRET",
    default_model: "model-old",
    api_base_url: "https://provider.example/v1",
    organization_id: "org_machine_local",
    openai_project_id: "proj_machine_local",
    validated_at: "2026-08-17T00:00:00.000Z",
  });

  try {
    return await operation({ tuttiHome, projectId });
  } finally {
    rmSync(tuttiHome, { recursive: true, force: true });
  }
}

describe("project OpenAI model management", () => {
  it("discovers models with the existing machine-local credential", async () => {
    await withConfiguredProvider(async ({ tuttiHome, projectId }) => {
      const result = await discoverProjectOpenAiModels({
        tuttiHome,
        projectId,
        discoverModels: (input) => {
          expect(input).toEqual({
            apiKey: "sk-proj-ABCDEFGHIJKLSECRET",
            apiBaseUrl: "https://provider.example/v1",
            organizationId: "org_machine_local",
            openAiProjectId: "proj_machine_local",
          });
          return Promise.resolve({ kind: "ok", models: ["model-a", "model-b"] });
        },
      });

      expect(result).toEqual({ kind: "ok", models: ["model-a", "model-b"] });
      expect(JSON.stringify(result)).not.toContain("SECRET");
    });
  });

  it("validates and atomically updates only model fields", async () => {
    await withConfiguredProvider(async ({ tuttiHome, projectId }) => {
      const authPath = resolveOpenAiCredentialPath(tuttiHome, projectId);
      const authBefore = readFileSync(authPath, "utf8");
      const result = await updateProjectOpenAiDefaultModel({
        tuttiHome,
        projectId,
        defaultModel: "model-new",
        expectedDefaultModel: "model-old",
        validateCredential: (input) => {
          expect(input).toMatchObject({
            apiKey: "sk-proj-ABCDEFGHIJKLSECRET",
            apiBaseUrl: "https://provider.example/v1",
            defaultModel: "model-new",
          });
          return Promise.resolve({
            kind: "ok",
            default_model: "model-new",
            validated_at: "2026-08-17T01:00:00.000Z",
          });
        },
      });

      expect(result).toMatchObject({
        kind: "updated",
        projection: {
          default_model: "model-new",
          validated_at: "2026-08-17T01:00:00.000Z",
        },
      });
      expect(readFileSync(authPath, "utf8")).toBe(authBefore);
      expect(readProjectOpenAiProviderConfig(tuttiHome, projectId)).toMatchObject({
        kind: "ok",
        config: {
          credential_ref: "cred_project",
          redacted_key: "sk-proj...CRET",
          default_model: "model-new",
          api_base_url: "https://provider.example/v1",
          organization_id: "org_machine_local",
          openai_project_id: "proj_machine_local",
          validated_at: "2026-08-17T01:00:00.000Z",
        },
      });
      expect(
        readFileSync(getProjectProviderConfigPath(tuttiHome, projectId), "utf8"),
      ).not.toContain("sk-proj-ABCDEFGHIJKLSECRET");
      expect(statSync(getProjectProviderConfigPath(tuttiHome, projectId)).mode & 0o777).toBe(0o600);
      expect(
        readdirSync(join(tuttiHome, "projects", projectId)).filter((entry) =>
          entry.endsWith(".tmp"),
        ),
      ).toEqual([]);
    });
  });

  it("does not mutate config when validation fails or the expected model is stale", async () => {
    await withConfiguredProvider(async ({ tuttiHome, projectId }) => {
      const configPath = getProjectProviderConfigPath(tuttiHome, projectId);
      const configBefore = readFileSync(configPath, "utf8");
      const failed = await updateProjectOpenAiDefaultModel({
        tuttiHome,
        projectId,
        defaultModel: "model-rejected",
        expectedDefaultModel: "model-old",
        validateCredential: () =>
          Promise.resolve({
            kind: "failed",
            reason: "provider_model_unavailable",
            retryable: false,
          }),
      });
      let staleValidatorCalled = false;
      const stale = await updateProjectOpenAiDefaultModel({
        tuttiHome,
        projectId,
        defaultModel: "model-new",
        expectedDefaultModel: "model-from-another-tab",
        validateCredential: () => {
          staleValidatorCalled = true;
          return Promise.resolve({
            kind: "ok",
            default_model: "model-new",
            validated_at: "2026-08-17T02:00:00.000Z",
          });
        },
      });

      expect(failed).toEqual({
        kind: "validation_failed",
        reason: "provider_model_unavailable",
        retryable: false,
      });
      expect(stale).toEqual({
        kind: "stale_default_model",
        current_default_model: "model-old",
      });
      expect(staleValidatorCalled).toBe(false);
      expect(readFileSync(configPath, "utf8")).toBe(configBefore);
    });
  });

  it("serializes concurrent updates so the second expected-model check becomes stale", async () => {
    await withConfiguredProvider(async ({ tuttiHome, projectId }) => {
      let releaseFirst: () => void = () => {};
      const firstValidation = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let firstStarted: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        firstStarted = resolve;
      });
      const first = updateProjectOpenAiDefaultModel({
        tuttiHome,
        projectId,
        defaultModel: "model-first",
        expectedDefaultModel: "model-old",
        validateCredential: async () => {
          firstStarted();
          await firstValidation;
          return {
            kind: "ok",
            default_model: "model-first",
            validated_at: "2026-08-17T03:00:00.000Z",
          };
        },
      });
      await started;
      const second = updateProjectOpenAiDefaultModel({
        tuttiHome,
        projectId,
        defaultModel: "model-second",
        expectedDefaultModel: "model-old",
        validateCredential: () =>
          Promise.resolve({
            kind: "ok",
            default_model: "model-second",
            validated_at: "2026-08-17T04:00:00.000Z",
          }),
      });
      releaseFirst();

      await expect(first).resolves.toMatchObject({ kind: "updated" });
      await expect(second).resolves.toEqual({
        kind: "stale_default_model",
        current_default_model: "model-first",
      });
    });
  });
});
