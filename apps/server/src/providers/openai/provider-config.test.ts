import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import { writeOpenAiApiKeyCredential } from "./credential-store.js";
import {
  createRedactedOpenAiProviderConfigProjection,
  getProjectProviderConfigPath,
  readOpenAiProviderConfigProjection,
  resolveOpenAiProviderConfig,
  resolveTuttiHome,
  writeProjectOpenAiProviderConfig,
} from "./provider-config.js";

function withTempTuttiHome<T>(fn: (tuttiHome: string) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-openai-provider-config-"));
  try {
    return fn(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("OpenAI provider config", () => {
  it("resolves relative and home-based TUTTI_HOME values", () => {
    expect(resolveTuttiHome(".tutti-dev/home", "/workspace")).toBe("/workspace/.tutti-dev/home");
    expect(resolveTuttiHome("~")).toBe(process.env.HOME);
  });

  it("reports not configured when project config is missing", () => {
    withTempTuttiHome((tuttiHome) => {
      const projectId = createProjectId();

      expect(resolveOpenAiProviderConfig({ tuttiHome, projectId })).toMatchObject({
        kind: "unavailable",
        reason: "project_config_missing",
      });
      expect(readOpenAiProviderConfigProjection({ tuttiHome, projectId })).toEqual({
        status: "not_configured",
      });
    });
  });

  it("prefers project config and returns redacted projection without provider secret", () => {
    withTempTuttiHome((tuttiHome) => {
      const projectId = createProjectId();
      const credentialRef = "cred_project";

      writeOpenAiApiKeyCredential({
        tuttiHome,
        projectId,
        credentialRef,
        apiKey: "sk-proj-ABCDEFGHIJKLSECRET",
      });
      writeProjectOpenAiProviderConfig(tuttiHome, projectId, {
        provider: "openai",
        auth_kind: "api_key",
        credential_ref: credentialRef,
        redacted_key: "sk-proj...CRET",
        default_model: "gpt-5.5",
        organization_id: "org_secret",
        openai_project_id: "proj_secret",
        validated_at: "2026-04-30T00:00:00.000Z",
      });

      const resolution = resolveOpenAiProviderConfig({ tuttiHome, projectId });

      expect(resolution.kind).toBe("project_config");
      if (resolution.kind !== "project_config") {
        return;
      }
      expect(createRedactedOpenAiProviderConfigProjection(resolution.config)).toEqual({
        status: "configured",
        provider: "openai",
        auth_kind: "api_key",
        redacted_key: "sk-proj...CRET",
        default_model: "gpt-5.5",
        validated_at: "2026-04-30T00:00:00.000Z",
      });
      const projectionText = JSON.stringify(
        createRedactedOpenAiProviderConfigProjection(resolution.config),
      );
      expect(projectionText).not.toContain("sk-proj-ABCDEFGHIJKLSECRET");
      expect(projectionText).not.toContain(credentialRef);
      expect(projectionText).not.toContain("org_secret");
      expect(projectionText).not.toContain("proj_secret");
    });
  });

  it("reports invalid project config and missing project credentials", () => {
    withTempTuttiHome((tuttiHome) => {
      const projectId = createProjectId();
      mkdirSync(join(tuttiHome, "projects", projectId), { recursive: true });
      writeFileSync(getProjectProviderConfigPath(tuttiHome, projectId), "{not toml", "utf8");

      expect(resolveOpenAiProviderConfig({ tuttiHome, projectId })).toMatchObject({
        kind: "unavailable",
        reason: "project_config_invalid",
        error: { code: "toml_parse_failed" },
      });

      writeProjectOpenAiProviderConfig(tuttiHome, projectId, {
        provider: "openai",
        auth_kind: "api_key",
        credential_ref: "cred_missing",
        redacted_key: "sk-proj...sing",
        default_model: "gpt-5.5",
        validated_at: "2026-04-30T00:00:00.000Z",
      });

      expect(resolveOpenAiProviderConfig({ tuttiHome, projectId })).toMatchObject({
        kind: "unavailable",
        reason: "project_credential_missing",
      });
      expect(readOpenAiProviderConfigProjection({ tuttiHome, projectId })).toMatchObject({
        status: "invalid",
        provider: "openai",
        auth_kind: "api_key",
        redacted_key: "sk-proj...sing",
        default_model: "gpt-5.5",
      });
    });
  });
});
