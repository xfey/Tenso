import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

import {
  ARTIFACT_MANIFEST_PATH,
  MAX_ARTIFACT_MANIFEST_BYTES,
  parseArtifactManifestContract,
  type ValidatedArtifactContract,
} from "./manifest-contract.js";
import {
  allocateArtifactPreviewPort,
  ArtifactDiagnosticBuffer,
  cleanupArtifactProcessRuntime,
  createArtifactPreviewEnv,
  createArtifactProcessRuntime,
  spawnArtifactPreviewProcess,
  terminateArtifactProcessTree,
  type ArtifactPreviewProcessPlan,
} from "./process-boundary.js";

export type ArtifactValidationReasonCode =
  | "artifact_applicability_failed"
  | "artifact_manifest_missing"
  | "artifact_manifest_invalid"
  | "artifact_static_entry_invalid"
  | "artifact_preview_script_missing"
  | "artifact_preview_start_failed"
  | "artifact_preview_not_ready"
  | "artifact_preview_entry_invalid";

export type ArtifactValidationDiagnosticSource =
  | "applicability_judge"
  | "manifest_parser"
  | "package_json"
  | "preview_process"
  | "ready_probe";

export type ArtifactValidationDiagnostic = {
  source: ArtifactValidationDiagnosticSource;
  text: string;
  truncated: boolean;
};

export type CandidateArtifactValidationFailure = {
  reason_code: ArtifactValidationReasonCode;
  summary: string;
  guidance: string;
  diagnostic: ArtifactValidationDiagnostic;
};

export type CandidateArtifactValidationResult =
  | { status: "not_declared" }
  | { status: "valid"; declaration: ValidatedArtifactContract }
  | { status: "invalid"; failure: CandidateArtifactValidationFailure };

export type ValidateCandidateArtifactOptions = {
  repoRoot: string;
  baseEnv?: NodeJS.ProcessEnv;
  spawnProcess?: (plan: ArtifactPreviewProcessPlan) => ChildProcessWithoutNullStreams;
  allocatePort?: () => Promise<number>;
  fetchImpl?: typeof fetch;
  terminateProcess?: (child: ChildProcessWithoutNullStreams) => Promise<void>;
  readyTimeoutMs?: number;
  probeIntervalMs?: number;
  probeRequestTimeoutMs?: number;
};

type SensitiveDiagnosticValues = {
  repoRoot: string;
  extra?: readonly string[];
};

type EntryProbeResult =
  | { kind: "valid" }
  | { kind: "retry"; text: string }
  | { kind: "invalid"; text: string };

const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;
const MAX_ENTRY_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_READY_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_PROBE_INTERVAL_MS = 250;
const DEFAULT_PROBE_REQUEST_TIMEOUT_MS = 2_000;
const MAX_ENTRY_REDIRECTS = 3;

function directDiagnostic(
  source: ArtifactValidationDiagnosticSource,
  text: string,
  sensitive: SensitiveDiagnosticValues,
): ArtifactValidationDiagnostic {
  const buffer = new ArtifactDiagnosticBuffer();
  buffer.append("stderr", text);
  const result = buffer.read([sensitive.repoRoot, ...(sensitive.extra ?? [])]);
  return {
    source,
    text: result.text.replace(/^\[stderr\]\n/u, ""),
    truncated: result.truncated,
  };
}

function failure(options: {
  reasonCode: ArtifactValidationReasonCode;
  summary: string;
  guidance: string;
  source: ArtifactValidationDiagnosticSource;
  detail: string;
  sensitive: SensitiveDiagnosticValues;
}): CandidateArtifactValidationResult {
  return {
    status: "invalid",
    failure: {
      reason_code: options.reasonCode,
      summary: options.summary,
      guidance: options.guidance,
      diagnostic: directDiagnostic(options.source, options.detail, options.sensitive),
    },
  };
}

function isContainedPath(root: string, target: string): boolean {
  const relativePath = relative(root, target);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function requireContainedRealPath(options: {
  repoRealPath: string;
  repoRelativePath: string;
  expectedKind: "file" | "directory";
  label: string;
}): { ok: true; path: string } | { ok: false; detail: string } {
  try {
    const unresolved = resolve(options.repoRealPath, options.repoRelativePath);
    const realPath = realpathSync.native(unresolved);
    if (!isContainedPath(options.repoRealPath, realPath)) {
      return { ok: false, detail: `${options.label} resolves outside the candidate repository` };
    }
    const stat = lstatSync(realPath);
    const expected = options.expectedKind === "file" ? stat.isFile() : stat.isDirectory();
    if (!expected) {
      return { ok: false, detail: `${options.label} is not a ${options.expectedKind}` };
    }
    return { ok: true, path: realPath };
  } catch (error) {
    const detail = error instanceof Error ? error.message : `${options.label} is unavailable`;
    return { ok: false, detail };
  }
}

function readCandidateManifest(
  repoRealPath: string,
):
  | { status: "not_declared" }
  | { status: "invalid"; detail: string }
  | { status: "declared"; contract: ValidatedArtifactContract } {
  const manifestPath = join(repoRealPath, ARTIFACT_MANIFEST_PATH);
  let stat;
  try {
    stat = lstatSync(manifestPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { status: "not_declared" };
    }
    return {
      status: "invalid",
      detail: error instanceof Error ? error.message : "Artifact manifest cannot be read",
    };
  }
  if (!stat.isFile()) {
    return { status: "invalid", detail: "Artifact manifest path is not a regular file" };
  }
  if (stat.size > MAX_ARTIFACT_MANIFEST_BYTES) {
    return { status: "invalid", detail: "Artifact manifest is too large" };
  }

  try {
    const parsed = parseArtifactManifestContract(readFileSync(manifestPath));
    return parsed.ok
      ? { status: "declared", contract: parsed.declaration }
      : { status: "invalid", detail: parsed.error.message };
  } catch (error) {
    return {
      status: "invalid",
      detail: error instanceof Error ? error.message : "Artifact manifest cannot be read",
    };
  }
}

function validateStaticCandidate(
  repoRealPath: string,
  contract: ValidatedArtifactContract,
): CandidateArtifactValidationResult {
  const runtime = contract.runtime;
  if (runtime.kind !== "static") {
    throw new Error("Expected a static Artifact contract");
  }

  const root = requireContainedRealPath({
    repoRealPath,
    repoRelativePath: runtime.root_path,
    expectedKind: "directory",
    label: "Static artifact root",
  });
  if (!root.ok) {
    return failure({
      reasonCode: "artifact_static_entry_invalid",
      summary: "The static Artifact root is not usable.",
      guidance: "Point root at an existing candidate directory inside the repository.",
      source: "manifest_parser",
      detail: root.detail,
      sensitive: { repoRoot: repoRealPath },
    });
  }

  const entry = requireContainedRealPath({
    repoRealPath: root.path,
    repoRelativePath: runtime.entry_path,
    expectedKind: "file",
    label: "Static artifact entry",
  });
  if (!entry.ok) {
    return failure({
      reasonCode: "artifact_static_entry_invalid",
      summary: "The static Artifact entry is not usable.",
      guidance: "Point entry at an existing HTML file inside the declared static root.",
      source: "manifest_parser",
      detail: entry.detail,
      sensitive: { repoRoot: repoRealPath, extra: [root.path] },
    });
  }

  return { status: "valid", declaration: contract };
}

function readPreviewScript(options: {
  repoRealPath: string;
  cwdPath: string;
}): { ok: true } | { ok: false; detail: string } {
  const packageJson = requireContainedRealPath({
    repoRealPath: options.repoRealPath,
    repoRelativePath: relative(options.repoRealPath, join(options.cwdPath, "package.json")),
    expectedKind: "file",
    label: "Server artifact package.json",
  });
  if (!packageJson.ok) {
    return packageJson;
  }

  try {
    const stat = lstatSync(packageJson.path);
    if (stat.size > MAX_PACKAGE_JSON_BYTES) {
      return { ok: false, detail: "Server artifact package.json is too large" };
    }
    const parsed = JSON.parse(readFileSync(packageJson.path, "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, detail: "Server artifact package.json must contain a JSON object" };
    }
    const scripts = (parsed as Record<string, unknown>).scripts;
    if (scripts === null || typeof scripts !== "object" || Array.isArray(scripts)) {
      return { ok: false, detail: "package.json scripts.artifact:preview is required" };
    }
    const preview = (scripts as Record<string, unknown>)["artifact:preview"];
    if (typeof preview !== "string" || preview.trim().length === 0) {
      return { ok: false, detail: "package.json scripts.artifact:preview is required" };
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : "Server artifact package.json is invalid",
    };
  }
}

async function readBoundedResponseBody(response: Response): Promise<Buffer> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_ENTRY_RESPONSE_BYTES) {
    throw new Error("Artifact entry response is too large");
  }
  if (response.body === null) {
    return Buffer.alloc(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        break;
      }
      const chunk = Buffer.from(result.value);
      total += chunk.byteLength;
      if (total > MAX_ENTRY_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("Artifact entry response is too large");
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function looksLikeHtml(content: Buffer): boolean {
  const prefix = content.subarray(0, 1024).toString("utf8").trimStart().toLowerCase();
  return prefix.startsWith("<!doctype html") || prefix.startsWith("<html");
}

async function probeServerEntry(options: {
  fetchImpl: typeof fetch;
  entryUrl: URL;
  requestTimeoutMs: number;
}): Promise<EntryProbeResult> {
  let current = options.entryUrl;
  for (let redirects = 0; redirects <= MAX_ENTRY_REDIRECTS; redirects += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.requestTimeoutMs);
    let response: Response;
    try {
      response = await options.fetchImpl(current, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : "Artifact entry request failed";
      return { kind: "retry", text };
    } finally {
      clearTimeout(timeout);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location === null) {
        return { kind: "invalid", text: `Artifact entry returned HTTP ${response.status}` };
      }
      if (redirects === MAX_ENTRY_REDIRECTS) {
        return { kind: "invalid", text: "Artifact entry redirected too many times" };
      }
      const next = new URL(location, current);
      if (next.origin !== options.entryUrl.origin) {
        return { kind: "invalid", text: "Artifact entry redirected outside its preview instance" };
      }
      current = next;
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      return { kind: "invalid", text: `Artifact entry returned HTTP ${response.status}` };
    }

    try {
      const content = await readBoundedResponseBody(response);
      const mediaType = response.headers.get("content-type")?.toLowerCase() ?? "";
      if (!mediaType.includes("text/html") && !looksLikeHtml(content)) {
        return {
          kind: "invalid",
          text: `Artifact entry returned ${mediaType || "non-HTML content"}`,
        };
      }
      return { kind: "valid" };
    } catch (error) {
      return {
        kind: "invalid",
        text: error instanceof Error ? error.message : "Artifact entry response is invalid",
      };
    }
  }
  return { kind: "invalid", text: "Artifact entry redirected too many times" };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function validateServerCandidate(
  repoRealPath: string,
  contract: ValidatedArtifactContract,
  options: ValidateCandidateArtifactOptions,
): Promise<CandidateArtifactValidationResult> {
  const runtime = contract.runtime;
  if (runtime.kind !== "server") {
    throw new Error("Expected a server Artifact contract");
  }
  const cwd = requireContainedRealPath({
    repoRealPath,
    repoRelativePath: runtime.cwd_path,
    expectedKind: "directory",
    label: "Server artifact cwd",
  });
  if (!cwd.ok) {
    return failure({
      reasonCode: "artifact_preview_script_missing",
      summary: "The server Artifact package directory is not usable.",
      guidance: "Point cwd at an npm package directory inside the candidate repository.",
      source: "package_json",
      detail: cwd.detail,
      sensitive: { repoRoot: repoRealPath },
    });
  }

  const script = readPreviewScript({ repoRealPath, cwdPath: cwd.path });
  if (!script.ok) {
    return failure({
      reasonCode: "artifact_preview_script_missing",
      summary: "The server Artifact preview script is missing or invalid.",
      guidance: "Add a non-empty scripts.artifact:preview command to cwd/package.json.",
      source: "package_json",
      detail: script.detail,
      sensitive: { repoRoot: repoRealPath, extra: [cwd.path] },
    });
  }

  const processRuntime = createArtifactProcessRuntime();
  const diagnostics = new ArtifactDiagnosticBuffer();
  let child: ChildProcessWithoutNullStreams | undefined;
  let port: number | undefined;
  let result: CandidateArtifactValidationResult | undefined;
  try {
    try {
      port = await (options.allocatePort ?? allocateArtifactPreviewPort)();
      const plan: ArtifactPreviewProcessPlan = {
        command: "npm",
        args: ["run", "artifact:preview"],
        cwd: cwd.path,
        env: createArtifactPreviewEnv({
          sourceEnv: options.baseEnv ?? process.env,
          port,
          runtime: processRuntime,
        }),
        port,
      };
      child = (options.spawnProcess ?? spawnArtifactPreviewProcess)(plan);
    } catch (error) {
      result = failure({
        reasonCode: "artifact_preview_start_failed",
        summary: "The server Artifact preview could not start.",
        guidance:
          "Fix the artifact:preview script so npm can start it with the injected HOST and PORT.",
        source: "preview_process",
        detail: error instanceof Error ? error.message : "Preview process could not start",
        sensitive: { repoRoot: repoRealPath, extra: [cwd.path, processRuntime.root] },
      });
    }

    if (child !== undefined && port !== undefined) {
      child.stdout.on("data", (chunk: Buffer) => diagnostics.append("stdout", chunk));
      child.stderr.on("data", (chunk: Buffer) => diagnostics.append("stderr", chunk));
      let processFailure: string | undefined;
      child.once("error", (error) => {
        processFailure = error.message;
      });
      child.once("close", (code, signal) => {
        processFailure =
          code === null
            ? `Preview process exited with signal ${signal ?? "unknown"}`
            : `Preview process exited with code ${code}`;
      });

      const deadline = Date.now() + (options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
      let lastRetryDetail = "Artifact entry did not accept a connection";
      while (result === undefined && Date.now() < deadline) {
        if (processFailure !== undefined) {
          const processOutput = diagnostics.read([
            repoRealPath,
            cwd.path,
            processRuntime.root,
            String(port),
          ]);
          const fallbackDiagnostic = directDiagnostic("preview_process", processFailure, {
            repoRoot: repoRealPath,
            extra: [cwd.path, processRuntime.root, String(port)],
          });
          result = {
            status: "invalid",
            failure: {
              reason_code: "artifact_preview_start_failed",
              summary: "The server Artifact preview exited before its entry became ready.",
              guidance:
                "Fix the artifact:preview script and make it keep listening on the injected HOST and PORT.",
              diagnostic: {
                source: "preview_process",
                text:
                  processOutput.text.trim().length > 0
                    ? processOutput.text
                    : fallbackDiagnostic.text,
                truncated: processOutput.truncated || fallbackDiagnostic.truncated,
              },
            },
          };
          break;
        }

        const probe = await probeServerEntry({
          fetchImpl: options.fetchImpl ?? fetch,
          entryUrl: new URL(`http://127.0.0.1:${port}${runtime.entry_path}`),
          requestTimeoutMs: options.probeRequestTimeoutMs ?? DEFAULT_PROBE_REQUEST_TIMEOUT_MS,
        });
        if (probe.kind === "valid") {
          result = { status: "valid", declaration: contract };
          break;
        }
        if (probe.kind === "invalid") {
          result = failure({
            reasonCode: "artifact_preview_entry_invalid",
            summary: "The server Artifact entry is not a renderable HTML response.",
            guidance: "Make the declared entry return successful HTML from the preview server.",
            source: "ready_probe",
            detail: probe.text,
            sensitive: {
              repoRoot: repoRealPath,
              extra: [cwd.path, processRuntime.root, String(port)],
            },
          });
          break;
        }
        lastRetryDetail = probe.text;
        await delay(options.probeIntervalMs ?? DEFAULT_PROBE_INTERVAL_MS);
      }

      if (result === undefined) {
        const processOutput = diagnostics.read([
          repoRealPath,
          cwd.path,
          processRuntime.root,
          String(port),
        ]);
        const fallbackDiagnostic = directDiagnostic("ready_probe", lastRetryDetail, {
          repoRoot: repoRealPath,
          extra: [cwd.path, processRuntime.root, String(port)],
        });
        result = {
          status: "invalid",
          failure: {
            reason_code: "artifact_preview_not_ready",
            summary: "The server Artifact preview did not become ready in time.",
            guidance:
              "Make artifact:preview listen promptly on the injected HOST and PORT and serve the declared entry.",
            diagnostic: {
              source: processOutput.text.trim().length > 0 ? "preview_process" : "ready_probe",
              text:
                processOutput.text.trim().length > 0 ? processOutput.text : fallbackDiagnostic.text,
              truncated: processOutput.truncated || fallbackDiagnostic.truncated,
            },
          },
        };
      }
    }
  } finally {
    if (child !== undefined) {
      await (options.terminateProcess ?? terminateArtifactProcessTree)(child);
    }
    cleanupArtifactProcessRuntime(processRuntime);
  }

  return (
    result ??
    failure({
      reasonCode: "artifact_preview_start_failed",
      summary: "The server Artifact preview validation did not complete.",
      guidance: "Fix the artifact:preview script and retry.",
      source: "preview_process",
      detail: "Preview validation ended without a result",
      sensitive: { repoRoot: repoRealPath },
    })
  );
}

export async function validateCandidateArtifact(
  options: ValidateCandidateArtifactOptions,
): Promise<CandidateArtifactValidationResult> {
  let repoRealPath: string;
  try {
    repoRealPath = realpathSync.native(options.repoRoot);
    if (!lstatSync(repoRealPath).isDirectory()) {
      throw new Error("Candidate repository root is not a directory");
    }
  } catch (error) {
    return failure({
      reasonCode: "artifact_manifest_invalid",
      summary: "The candidate repository could not be inspected for an Artifact.",
      guidance: "Retry with a valid candidate workspace.",
      source: "manifest_parser",
      detail: error instanceof Error ? error.message : "Candidate repository is unavailable",
      sensitive: { repoRoot: options.repoRoot },
    });
  }

  const candidate = readCandidateManifest(repoRealPath);
  if (candidate.status === "not_declared") {
    return { status: "not_declared" };
  }
  if (candidate.status === "invalid") {
    return failure({
      reasonCode: "artifact_manifest_invalid",
      summary: "The candidate Artifact manifest is invalid.",
      guidance: "Rewrite tutti.artifact.json using the complete strict manifest contract.",
      source: "manifest_parser",
      detail: candidate.detail,
      sensitive: { repoRoot: repoRealPath },
    });
  }

  return candidate.contract.runtime.kind === "static"
    ? validateStaticCandidate(repoRealPath, candidate.contract)
    : await validateServerCandidate(repoRealPath, candidate.contract, options);
}
