import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { readOpenAiApiKeyCredential, resolveOpenAiCredentialPath } from "./credential-store.js";
import { readProjectOpenAiProviderConfig } from "./provider-config.js";
import { configureProjectOpenAiProvider } from "./provider-setup.js";

function withTempTuttiHome<T>(fn: (tuttiHome: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-provider-setup-"));
  return Promise.resolve(fn(tempDir)).finally(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });
}

describe("project OpenAI provider setup", () => {
  it("accepts bearer tokens from OpenAI-compatible providers without requiring an sk- prefix", async () => {
    await withTempTuttiHome(async (tuttiHome) => {
      const projectId = createProjectId();
      const result = await configureProjectOpenAiProvider({
        tuttiHome,
        projectId,
        apiKey: "compatible-provider-token",
        apiBaseUrl: "https://provider.example/v1",
        defaultModel: "compatible-model",
        createCredentialRef: () => "cred_compatible",
        validateCredential: (input) => {
          expect(input.apiKey).toBe("compatible-provider-token");
          return Promise.resolve({
            kind: "ok",
            default_model: "compatible-model",
            validated_at: "2026-07-30T00:00:00.000Z",
          });
        },
      });

      expect(result).toMatchObject({
        kind: "configured",
        projection: { redacted_key: "key...oken" },
      });
      expect(readOpenAiApiKeyCredential(tuttiHome, projectId, "cred_compatible").secret).toBe(
        "compatible-provider-token",
      );
    });
  });

  it("validates and writes project-level auth/config without exposing the secret in projection", async () => {
    await withTempTuttiHome(async (tuttiHome) => {
      const projectId = createProjectId();
      const result = await configureProjectOpenAiProvider({
        tuttiHome,
        projectId,
        apiKey: "sk-proj-1234567890SECRET",
        apiBaseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-5.5",
        createCredentialRef: () => "cred_project",
        now: () => new Date("2026-06-01T00:00:00.000Z"),
        validateCredential: (input) => {
          expect(input).toMatchObject({
            apiKey: "sk-proj-1234567890SECRET",
            apiBaseUrl: "https://api.openai.com/v1",
            defaultModel: "gpt-5.5",
          });
          return Promise.resolve({
            kind: "ok",
            default_model: input.defaultModel ?? "gpt-5.5",
            validated_at: "2026-06-01T00:00:00.000Z",
          });
        },
      });

      expect(result.kind).toBe("configured");
      if (result.kind !== "configured") {
        return;
      }

      expect(resolveOpenAiCredentialPath(tuttiHome, projectId)).toBe(
        join(tuttiHome, "projects", projectId, "auth.json"),
      );
      expect(readOpenAiApiKeyCredential(tuttiHome, projectId, "cred_project").secret).toBe(
        "sk-proj-1234567890SECRET",
      );
      expect(readProjectOpenAiProviderConfig(tuttiHome, projectId)).toMatchObject({
        kind: "ok",
        config: {
          credential_ref: "cred_project",
          redacted_key: "sk-proj...CRET",
          api_base_url: "https://api.openai.com/v1",
        },
      });
      expect(JSON.stringify(result.projection)).not.toContain("sk-proj-1234567890SECRET");
      expect(JSON.stringify(result.projection)).not.toContain("cred_project");
    });
  });

  it("does not write auth files when validation fails", async () => {
    await withTempTuttiHome(async (tuttiHome) => {
      const projectId = createProjectId();
      const result = await configureProjectOpenAiProvider({
        tuttiHome,
        projectId,
        apiKey: "sk-proj-1234567890SECRET",
        validateCredential: () =>
          Promise.resolve({
            kind: "failed",
            reason: "provider_auth_invalid",
            retryable: false,
          }),
      });

      expect(result).toMatchObject({
        kind: "validation_failed",
        reason: "provider_auth_invalid",
      });
      expect(existsSync(resolveOpenAiCredentialPath(tuttiHome, projectId))).toBe(false);
      expect(readProjectOpenAiProviderConfig(tuttiHome, projectId)).toMatchObject({
        kind: "missing",
      });
    });
  });
});
