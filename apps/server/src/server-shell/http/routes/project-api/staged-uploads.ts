import { createHash } from "node:crypto";

import type {
  RelayUploadPurpose,
  Sha256Digest,
  StagedUploadReference,
} from "@tutti/shared/schemas/api";

import { maxStagedUploadBytesForPurpose } from "@tutti/shared/schemas/api";

import { HostProjectStoreUnavailableError, HostProjectValidationError } from "./errors.js";
import type { HostProjectApiRouteOptions, ResolvedStagedUpload } from "./types.js";

export type DownloadedStagedUpload = {
  resolved: ResolvedStagedUpload;
  content: Buffer;
};

function sha256Digest(content: Buffer): Sha256Digest {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function requireStagedUploadResolver(
  options: HostProjectApiRouteOptions,
): NonNullable<HostProjectApiRouteOptions["resolveStagedUpload"]> {
  if (options.resolveStagedUpload === undefined) {
    throw new HostProjectStoreUnavailableError();
  }

  return options.resolveStagedUpload;
}

export type StagedUploadResolver = NonNullable<HostProjectApiRouteOptions["resolveStagedUpload"]>;

function assertResolvedUploadMetadata(options: {
  expected: StagedUploadReference;
  resolved: ResolvedStagedUpload;
  purpose: RelayUploadPurpose;
}): void {
  if (options.resolved.upload.purpose !== options.purpose) {
    throw new HostProjectValidationError("Upload purpose does not match this endpoint");
  }
  if (options.resolved.upload.file_name !== options.expected.file_name) {
    throw new HostProjectValidationError("Upload file name does not match staged metadata");
  }
  if (options.resolved.upload.size_bytes !== options.expected.size_bytes) {
    throw new HostProjectValidationError("Upload size does not match staged metadata");
  }
  if (options.resolved.upload.sha256 !== options.expected.sha256) {
    throw new HostProjectValidationError("Upload digest does not match staged metadata");
  }
  if (
    options.expected.media_type !== undefined &&
    options.resolved.upload.media_type !== options.expected.media_type
  ) {
    throw new HostProjectValidationError("Upload media type does not match staged metadata");
  }
}

async function readResponseBodyWithLimit(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new HostProjectValidationError("Upload content size does not match staged metadata");
    }
  }

  if (response.body === null) {
    const content = Buffer.from(await response.arrayBuffer());
    if (content.byteLength > maxBytes) {
      throw new HostProjectValidationError("Upload content size does not match staged metadata");
    }

    return content;
  }

  const reader = response.body.getReader();
  const content = Buffer.allocUnsafe(maxBytes);
  let totalBytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      if (!(chunk.value instanceof Uint8Array)) {
        throw new HostProjectValidationError("Upload object could not be downloaded");
      }
      const value: Uint8Array = chunk.value;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw new HostProjectValidationError("Upload content size does not match staged metadata");
      }
      content.set(value, totalBytes - value.byteLength);
    }
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
      // The fetch body may already be closed.
    }
    throw error;
  } finally {
    reader.releaseLock();
  }

  return content.subarray(0, totalBytes);
}

async function fetchUploadBytes(url: string, maxBytes: number): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(30 * 60_000),
    });
  } catch {
    throw new HostProjectValidationError("Upload object could not be downloaded");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new HostProjectValidationError("Upload object could not be downloaded");
  }

  return readResponseBodyWithLimit(response, maxBytes);
}

async function disposeResolvedStagedUpload(
  upload: ResolvedStagedUpload,
  status: "completed" | "aborted",
): Promise<void> {
  try {
    await fetch(upload.delete.url, {
      method: "DELETE",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // R2 lifecycle cleanup remains the fallback for already-staged uploads.
  }

  try {
    await upload.complete(status);
  } catch {
    // Completion metadata is best-effort after the host has decided the terminal status.
  }
}

export async function downloadStagedUploadWithResolver(options: {
  resolveStagedUpload: StagedUploadResolver;
  expected: StagedUploadReference;
  purpose: RelayUploadPurpose;
}): Promise<DownloadedStagedUpload> {
  const maxBytes = maxStagedUploadBytesForPurpose(options.purpose);
  if (options.expected.size_bytes > maxBytes) {
    throw new HostProjectValidationError(`Upload content cannot exceed ${maxBytes} bytes`);
  }

  let resolved: ResolvedStagedUpload;
  try {
    resolved = await options.resolveStagedUpload(options.expected.upload_id);
  } catch {
    throw new HostProjectValidationError("Upload session could not be resolved");
  }
  assertResolvedUploadMetadata({
    expected: options.expected,
    resolved,
    purpose: options.purpose,
  });

  let content: Buffer;
  try {
    content = await fetchUploadBytes(resolved.get.url, options.expected.size_bytes);
    if (content.byteLength !== options.expected.size_bytes) {
      throw new HostProjectValidationError("Upload content size does not match staged metadata");
    }
    if (sha256Digest(content) !== options.expected.sha256) {
      throw new HostProjectValidationError("Upload content digest does not match staged metadata");
    }
  } catch (error) {
    await disposeResolvedStagedUpload(resolved, "aborted");
    throw error;
  }

  return {
    resolved,
    content,
  };
}

export async function downloadStagedUpload(options: {
  routeOptions: HostProjectApiRouteOptions;
  expected: StagedUploadReference;
  purpose: RelayUploadPurpose;
}): Promise<DownloadedStagedUpload> {
  return downloadStagedUploadWithResolver({
    resolveStagedUpload: requireStagedUploadResolver(options.routeOptions),
    expected: options.expected,
    purpose: options.purpose,
  });
}

export async function cleanupDownloadedStagedUpload(upload: DownloadedStagedUpload): Promise<void> {
  await disposeResolvedStagedUpload(upload.resolved, "completed");
}

export async function abortDownloadedStagedUpload(upload: DownloadedStagedUpload): Promise<void> {
  await disposeResolvedStagedUpload(upload.resolved, "aborted");
}
