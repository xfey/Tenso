import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { OPENAI_API_KEY_AUTH_KIND, OPENAI_PROVIDER } from "../providers/openai/model-config.js";
import type { OpenAiProviderConfig } from "../providers/openai/provider-config.js";
import {
  runArtifactCandidateGate,
  type ArtifactApplicabilityJudgeInput,
} from "./artifact-applicability.js";

function providerConfig(): OpenAiProviderConfig {
  return {
    provider: OPENAI_PROVIDER,
    auth_kind: OPENAI_API_KEY_AUTH_KIND,
    credential_ref: "cred_artifact_test",
    redacted_key: "sk-...test",
    validated_at: "2026-07-29T00:00:00.000Z",
    default_model: "gpt-5.5",
  };
}

async function withRepo<T>(fn: (repoRoot: string) => Promise<T>): Promise<T> {
  const repoRoot = mkdtempSync(join(tmpdir(), "tutti-artifact-gate-"));
  try {
    return await fn(repoRoot);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

function gateOptions(repoRoot: string, changedPaths: string[]) {
  return {
    repoRoot,
    task: {
      title: "Update the project",
      goal: "Implement the requested change.",
      scope: ["Keep the change focused."],
    },
    diff: {
      has_changes: changedPaths.length > 0,
      changed_paths: changedPaths,
      summary: changedPaths.map((path) => `?? ${path}`).join("\n"),
    },
    config: providerConfig(),
    apiKey: "sk-test-secret-value",
  };
}

describe("Artifact applicability gate", () => {
  it("requires a manifest for deterministic browser-viewable evidence", async () => {
    await withRepo(async (repoRoot) => {
      writeFileSync(join(repoRoot, "index.html"), "<!doctype html><h1>Page</h1>");
      let judgeCalls = 0;
      const result = await runArtifactCandidateGate({
        ...gateOptions(repoRoot, ["index.html"]),
        judge: () => {
          judgeCalls += 1;
          return Promise.resolve({ decision: "not_applicable", reason: "should not run" });
        },
      });

      expect(result).toMatchObject({
        status: "failed",
        correctable: true,
        failure: {
          reason_code: "artifact_manifest_missing",
          diagnostic: { source: "manifest_parser" },
        },
      });
      expect(judgeCalls).toBe(0);
    });
  });

  it("accepts clearly docs-only candidates without invoking the judge", async () => {
    await withRepo(async (repoRoot) => {
      let judgeCalls = 0;
      const result = await runArtifactCandidateGate({
        ...gateOptions(repoRoot, ["docs/README.md", "CHANGELOG.md"]),
        judge: () => {
          judgeCalls += 1;
          return Promise.resolve({ decision: "artifact_required", reason: "should not run" });
        },
      });
      expect(result).toEqual({
        status: "passed",
        disposition: "not_applicable",
        reason: "The candidate only changes documentation files.",
      });
      expect(judgeCalls).toBe(0);
    });
  });

  it("uses a bounded read-only judge for ambiguous CLI candidates", async () => {
    await withRepo(async (repoRoot) => {
      writeFileSync(
        join(repoRoot, "package.json"),
        JSON.stringify({ bin: { demo: "cli.js" }, scripts: { test: "node test.js" } }),
      );
      let received: ArtifactApplicabilityJudgeInput | undefined;
      const result = await runArtifactCandidateGate({
        ...gateOptions(repoRoot, ["cli.js"]),
        judge: (input) => {
          received = input;
          return Promise.resolve({
            decision: "not_applicable",
            reason: "The candidate changes a CLI package with no browser entry.",
          });
        },
      });

      expect(result).toMatchObject({ status: "passed", disposition: "not_applicable" });
      expect(received).toMatchObject({
        task: { title: "Update the project" },
        candidate: {
          changed_paths: ["cli.js"],
        },
      });
      expect(received?.candidate.repo_evidence).toContain(
        "root package.json declares a CLI bin entry",
      );
      expect(Object.keys(received ?? {})).toEqual(["task", "candidate"]);
    });
  });

  it("retries a retryable judge failure once and then uses the decision", async () => {
    await withRepo(async (repoRoot) => {
      let calls = 0;
      const result = await runArtifactCandidateGate({
        ...gateOptions(repoRoot, ["src/tool.ts"]),
        judge: () => {
          calls += 1;
          if (calls === 1) {
            return Promise.reject(
              Object.assign(new Error("provider temporarily failed"), {
                retryable: true,
              }),
            );
          }
          return Promise.resolve({
            decision: "not_applicable",
            reason: "The candidate changes an internal tool without a browser entry.",
          });
        },
      });
      expect(result).toMatchObject({ status: "passed", disposition: "not_applicable" });
      expect(calls).toBe(2);
    });
  });

  it("fails closed after two retryable judge failures", async () => {
    await withRepo(async (repoRoot) => {
      let calls = 0;
      const result = await runArtifactCandidateGate({
        ...gateOptions(repoRoot, ["src/tool.ts"]),
        judge: () => {
          calls += 1;
          return Promise.reject(
            Object.assign(new Error(`provider failed at ${repoRoot}`), { retryable: true }),
          );
        },
      });
      expect(result).toMatchObject({
        status: "failed",
        correctable: false,
        failure: {
          reason_code: "artifact_applicability_failed",
          diagnostic: { source: "applicability_judge" },
        },
      });
      expect(calls).toBe(2);
      expect(JSON.stringify(result)).not.toContain(repoRoot);
    });
  });

  it("validates every declared candidate before considering changed paths", async () => {
    await withRepo(async (repoRoot) => {
      writeFileSync(
        join(repoRoot, "tutti.artifact.json"),
        JSON.stringify({
          version: 1,
          artifact: {
            title: "Invalid Server",
            kind: "server",
            root: ".",
            entry: "/",
            network: false,
          },
        }),
      );
      let judgeCalls = 0;
      const result = await runArtifactCandidateGate({
        ...gateOptions(repoRoot, ["src/backend.ts"]),
        judge: () => {
          judgeCalls += 1;
          return Promise.resolve({ decision: "not_applicable", reason: "should not run" });
        },
      });
      expect(result).toMatchObject({
        status: "failed",
        correctable: true,
        failure: { reason_code: "artifact_manifest_invalid" },
      });
      expect(judgeCalls).toBe(0);
    });
  });
});
