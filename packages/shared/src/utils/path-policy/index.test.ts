import { describe, expect, it } from "vitest";

import {
  classifyRepositoryPathMetadata,
  classifyViewerPath,
  isViewerPathAllowed,
} from "./index.js";

describe("repository path metadata policy", () => {
  it("allows secret-like filenames without granting content access", () => {
    expect(classifyRepositoryPathMetadata(".env.example")).toEqual({
      kind: "allowed",
      normalized_path: ".env.example",
      path_kind: "project_relative",
    });
    expect(classifyRepositoryPathMetadata("config/credentials.json")).toMatchObject({
      kind: "allowed",
      normalized_path: "config/credentials.json",
    });
    expect(classifyRepositoryPathMetadata(" config/.env.example ")).toMatchObject({
      kind: "allowed",
      normalized_path: " config/.env.example ",
    });
    expect(classifyViewerPath(".env.example")).toMatchObject({
      kind: "rejected",
      reason_code: "secret_like_path",
    });
  });

  it("still rejects paths outside safe repo-relative metadata boundaries", () => {
    for (const path of [
      "/Users/example/project/.env",
      "../project/.env",
      ".git/config",
      ".tutti/runtime.json",
      "src/unsafe\u0000name",
    ]) {
      expect(classifyRepositoryPathMetadata(path).kind).toBe("rejected");
    }
  });
});

describe("viewer path policy", () => {
  it("normalizes safe project-relative paths", () => {
    expect(classifyViewerPath("src//features/./index.ts")).toEqual({
      kind: "allowed",
      normalized_path: "src/features/index.ts",
      path_kind: "project_relative",
    });
    expect(classifyViewerPath("")).toEqual({
      kind: "allowed",
      normalized_path: "",
      path_kind: "root",
    });
  });

  it("rejects absolute paths and parent traversal", () => {
    expect(classifyViewerPath("/Users/example/project/README.md")).toMatchObject({
      kind: "rejected",
      reason_code: "absolute_path",
    });
    expect(classifyViewerPath("src/../package.json")).toMatchObject({
      kind: "rejected",
      reason_code: "parent_traversal",
    });
  });

  it("rejects private repo, Tenso, and secret-like paths", () => {
    expect(classifyViewerPath(".git/config")).toMatchObject({
      kind: "rejected",
      reason_code: "git_path",
    });
    expect(classifyViewerPath(".tutti/binding.json")).toMatchObject({
      kind: "rejected",
      reason_code: "private_tutti_path",
    });
    expect(classifyViewerPath("ops/prod.pem")).toMatchObject({
      kind: "rejected",
      reason_code: "secret_like_path",
    });
    expect(classifyViewerPath(".env.local")).toMatchObject({
      kind: "rejected",
      reason_code: "secret_like_path",
    });
  });

  it("exposes a boolean helper", () => {
    expect(isViewerPathAllowed("README.md")).toBe(true);
    expect(isViewerPathAllowed("id_ed25519")).toBe(false);
  });
});
