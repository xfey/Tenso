import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectId } from "@tutti/shared/ids";
import { describe, expect, it } from "vitest";

import {
  providerValidationFailureMessage,
  renderProviderForm,
  writeProviderSetupValidationLog,
} from "./provider-tui.js";

async function withTempTuttiHome<T>(fn: (tuttiHome: string) => T | Promise<T>): Promise<T> {
  const tempDir = mkdtempSync(join(tmpdir(), "tutti-provider-tui-"));
  try {
    return await fn(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("provider setup TUI helpers", () => {
  it("renders a compact provider setup form with focused input affordance", () => {
    const baseUrlForm = renderProviderForm({
      tty: false,
      state: {
        step: "base-url",
        baseUrl: "",
        apiKey: "",
        error: undefined,
      },
    });
    const apiKeyForm = renderProviderForm({
      tty: false,
      state: {
        step: "api-key",
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        error: undefined,
      },
    });
    const modelForm = renderProviderForm({
      tty: false,
      state: {
        step: "model",
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        modelOptions: ["gpt-5.5", "gpt-5.5-mini"],
        modelListStatus: "loaded",
        selectedModelIndex: 1,
        customModel: "",
        error: undefined,
      },
    });
    const customModelForm = renderProviderForm({
      tty: false,
      state: {
        step: "model",
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        modelOptions: [],
        modelListStatus: "unavailable",
        selectedModelIndex: 0,
        customModel: "custom-model",
        error: undefined,
      },
    });

    expect(baseUrlForm).toContain("Connect a provider compatible with OpenAI's Responses API.");
    expect(baseUrlForm).toContain("Step 1/3  Base URL");
    expect(baseUrlForm).toContain(
      "OpenAI-compatible Responses API base URL; must expose POST /responses.",
    );
    expect(baseUrlForm).toContain(
      [
        "+--------------------------------------------------------------+",
        "| \u001B[5m_\u001B[25m                                                            |",
        "+--------------------------------------------------------------+",
      ].join("\n"),
    );
    expect(baseUrlForm).toContain("[Enter] Continue    [Esc] Cancel");
    expect(baseUrlForm).not.toContain("Base URL\n+");
    expect(baseUrlForm).not.toContain("Enter the base URL for your OpenAI-compatible provider.");
    expect(baseUrlForm).not.toContain(
      "----------------------------------------------------------------",
    );

    expect(apiKeyForm).toContain("Step 2/3  API Key");
    expect(apiKeyForm).toContain("Stored only in the machine-local Tenso credential store.");
    expect(apiKeyForm).toContain("| *******\u001B[5m_\u001B[25m");
    expect(apiKeyForm).not.toContain("API Key\n+");
    expect(apiKeyForm).toContain("[Enter] Continue    [Esc] Back to Base URL");

    expect(modelForm).toContain("Step 3/3  Model");
    expect(modelForm).toContain("Choose a model with Up/Down");
    expect(modelForm).toContain("  gpt-5.5");
    expect(modelForm).toContain("> gpt-5.5-mini");
    expect(modelForm).toContain("  Custom model (type your own)");
    expect(modelForm).toContain("[Enter] Validate    [Esc] Back to API Key");

    expect(customModelForm).toContain("Could not read the model list.");
    expect(customModelForm).toContain("> Custom model (type your own)");
    expect(customModelForm).toContain("| custom-model\u001B[5m_\u001B[25m");
  });

  it("maps provider validation failures to concise terminal messages", () => {
    expect(
      providerValidationFailureMessage({
        kind: "validation_failed",
        reason: "provider_network_error",
        retryable: true,
      }),
    ).toBe("Could not reach a Responses API-compatible endpoint.");
    expect(
      providerValidationFailureMessage({
        kind: "validation_failed",
        reason: "provider_auth_invalid",
        retryable: false,
      }),
    ).toBe("API key was rejected.");
  });

  it("writes redacted provider validation diagnostics to the host log", async () => {
    await withTempTuttiHome((tuttiHome) => {
      const projectId = createProjectId();
      const logged = writeProviderSetupValidationLog({
        tuttiHome,
        now: () => new Date("2026-07-06T00:00:00.000Z"),
        event: {
          event: "provider_validation_exception",
          project_id: projectId,
          error: new Error(
            "Could not reach provider with sk-proj-1234567890SECRET at /Users/example/project",
          ),
        },
      });

      const text = readFileSync(join(tuttiHome, "logs", "host.log"), "utf8");
      expect(logged).toBe(true);
      expect(text).toContain("provider_validation_exception");
      expect(text).toContain(projectId);
      expect(text).toContain("[REDACTED:provider_api_key]");
      expect(text).toContain("[REDACTED:local_path]");
      expect(text).not.toContain("sk-proj-1234567890SECRET");
      expect(text).not.toContain("/Users/example/project");
    });
  });
});
