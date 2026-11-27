import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  createOpenAiCredentialRef,
  createRedactedOpenAiApiKeyLabel,
  isOpenAiCredentialRef,
  readOpenAiApiKeyCredential,
  resolveOpenAiCredentialPath,
  writeOpenAiApiKeyCredential,
} from "./credential-store.js";

function withTempTuttiHome<T>(fn: (tuttiHome: string) => T): T {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-openai-credentials-"));
  try {
    return fn(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("OpenAI credential store", () => {
  it("writes and reads API key credentials through opaque refs only", () => {
    withTempTuttiHome((tuttiHome) => {
      const projectId = createProjectId();
      const credentialRef = "cred_openai_default";
      const apiKey = "sk-proj-1234567890SECRET";

      const written = writeOpenAiApiKeyCredential({
        tuttiHome,
        projectId,
        credentialRef,
        apiKey,
        now: () => new Date("2026-04-30T00:00:00.000Z"),
      });

      expect(written).toEqual({
        provider: "openai",
        auth_kind: "api_key",
        secret: apiKey,
        created_at: "2026-04-30T00:00:00.000Z",
        updated_at: "2026-04-30T00:00:00.000Z",
      });
      expect(readOpenAiApiKeyCredential(tuttiHome, projectId, credentialRef)).toEqual(written);

      const credentialPath = resolveOpenAiCredentialPath(tuttiHome, projectId, credentialRef);
      expect(statSync(credentialPath).mode & 0o777).toBe(0o600);
      expect(statSync(tuttiHome).mode & 0o777).toBe(0o700);
      expect(readFileSync(credentialPath, "utf8")).toContain(apiKey);
    });
  });

  it("creates a redacted key label without returning the original secret", () => {
    const apiKey = "sk-proj-1234567890SECRET";

    expect(createRedactedOpenAiApiKeyLabel(apiKey)).toBe("sk-proj...CRET");
    expect(createRedactedOpenAiApiKeyLabel(apiKey)).not.toContain(apiKey);
    expect(createRedactedOpenAiApiKeyLabel("compatible-provider-token")).toBe("key...oken");
  });

  it("keeps the project auth file scoped to the current credential", () => {
    withTempTuttiHome((tuttiHome) => {
      const projectId = createProjectId();
      writeOpenAiApiKeyCredential({
        tuttiHome,
        projectId,
        credentialRef: "cred_old",
        apiKey: "sk-proj-1111111111OLD",
      });
      writeOpenAiApiKeyCredential({
        tuttiHome,
        projectId,
        credentialRef: "cred_current",
        apiKey: "sk-proj-2222222222CURRENT",
      });

      expect(readOpenAiApiKeyCredential(tuttiHome, projectId, "cred_current").secret).toBe(
        "sk-proj-2222222222CURRENT",
      );
      expect(() => readOpenAiApiKeyCredential(tuttiHome, projectId, "cred_old")).toThrow(
        "credential_missing",
      );
    });
  });

  it("creates opaque credential refs", () => {
    const credentialRef = createOpenAiCredentialRef();

    expect(isOpenAiCredentialRef(credentialRef)).toBe(true);
    expect(credentialRef).toMatch(/^cred_/u);
  });

  it("rejects path-like credential refs and missing credentials", () => {
    withTempTuttiHome((tuttiHome) => {
      const projectId = createProjectId();
      expect(() =>
        writeOpenAiApiKeyCredential({
          tuttiHome,
          projectId,
          credentialRef: "cred_../openai",
          apiKey: "sk-proj-1234567890SECRET",
        }),
      ).toThrow("invalid_credential_ref");
      expect(() => readOpenAiApiKeyCredential(tuttiHome, projectId, "cred_missing")).toThrow(
        "credential_missing",
      );
    });
  });
});
