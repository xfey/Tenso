import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { Transform } from "node:stream";
import { finished } from "node:stream/promises";
import type { CompletedResultDownloadStatus } from "@tutti/shared/schemas/api";
import type {
  ResultDownloadDescriptor,
  ResultDownloadControlResponse,
} from "@tutti/shared/schemas/internal";

export type ResultDownloadResolver = (
  file: ResultDownloadDescriptor,
) => Promise<ResultDownloadControlResponse>;
export class ResultDownloadUnavailableError extends Error {
  readonly code = "host_unavailable";
  readonly statusCode = 503;
  constructor() {
    super("The file could not be prepared for download. Please try again.");
  }
}

export async function uploadResultBlob(options: {
  workspaceRoot: string;
  file: ResultDownloadDescriptor;
  target: Extract<ResultDownloadControlResponse, { status: "upload" }>;
  signal: AbortSignal;
  fetch?: typeof fetch;
}): Promise<void> {
  const child = spawn("git", ["cat-file", "blob", options.file.blob_oid], {
    cwd: options.workspaceRoot,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.resume();
  const exited = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(30 * 60_000)]);
  const stop = () => {
    child.kill("SIGKILL");
  };
  signal.addEventListener("abort", stop, { once: true });
  const digest = createHash(options.file.blob_oid.length === 40 ? "sha1" : "sha256");
  digest.update(`blob ${options.file.size_bytes}\0`);
  let complete = false;
  let size = 0;
  // Attach immediately: a short-lived Git child can close its stdout before TLS/fetch
  // starts pulling an async iterator. A bounded transform retains those initial bytes.
  const body = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (signal.aborted || size > options.file.size_bytes)
        return callback(new ResultDownloadUnavailableError());
      digest.update(chunk);
      callback(null, chunk);
    },
    flush(callback) {
      if (size !== options.file.size_bytes || digest.digest("hex") !== options.file.blob_oid)
        return callback(new ResultDownloadUnavailableError());
      complete = true;
      callback();
    },
  });
  child.once("error", () => body.destroy(new ResultDownloadUnavailableError()));
  child.stdout.on("error", () => body.destroy(new ResultDownloadUnavailableError()));
  child.stdout.pipe(body);
  const cancelBody = () => body.destroy(new ResultDownloadUnavailableError());
  signal.addEventListener("abort", cancelBody, { once: true });
  const bodyDone = finished(body);
  void bodyDone.catch(() => undefined);
  try {
    signal.throwIfAborted();
    // Node fetch may skip an async body with Content-Length: 0. Still verify the Git blob.
    if (options.file.size_bytes === 0) {
      body.resume();
      await bodyDone;
    }
    const response = await (options.fetch ?? fetch)(options.target.url, {
      method: "PUT",
      headers: options.target.headers,
      body: options.file.size_bytes === 0 ? new Uint8Array() : body,
      duplex: "half",
      redirect: "error",
      signal,
    });
    await response.body?.cancel();
    if (!response.ok) throw new ResultDownloadUnavailableError();
    await bodyDone;
    if (!complete || (await exited) !== 0) throw new ResultDownloadUnavailableError();
  } catch {
    throw new ResultDownloadUnavailableError();
  } finally {
    body.destroy();
    stop();
    signal.removeEventListener("abort", stop);
    signal.removeEventListener("abort", cancelBody);
    await exited;
  }
}

type Job = {
  status: CompletedResultDownloadStatus["status"];
  promise: Promise<void>;
  touched: number;
};
export class ResultDownloadManager {
  private readonly jobs = new Map<string, Job>();
  private readonly abort = new AbortController();
  constructor(
    private readonly options: {
      resolve: ResultDownloadResolver;
      workspaceRoot: string;
      upload?: typeof uploadResultBlob;
    },
  ) {}
  private key(file: ResultDownloadDescriptor) {
    return `${file.blob_oid}:${file.size_bytes}`;
  }
  status(file: ResultDownloadDescriptor): CompletedResultDownloadStatus {
    return { status: this.jobs.get(this.key(file))?.status ?? "failed" };
  }
  prepare(file: ResultDownloadDescriptor): CompletedResultDownloadStatus {
    if (this.abort.signal.aborted) throw new ResultDownloadUnavailableError();
    const key = this.key(file),
      previous = this.jobs.get(key);
    if (previous?.status === "preparing") return { status: "preparing" };
    // Terminal entries contain no capability. Recheck R2 on each explicit request,
    // so expiry, object deletion and Host restarts cannot produce stale success.
    for (const [id, job] of this.jobs)
      if (job.status !== "preparing" && Date.now() - job.touched > 5 * 60_000) this.jobs.delete(id);
    if (this.jobs.size >= 64) {
      const terminal = [...this.jobs].find(([, job]) => job.status !== "preparing");
      if (terminal) this.jobs.delete(terminal[0]);
    }
    if (
      [...this.jobs.values()].filter((job) => job.status === "preparing").length >= 2 ||
      this.jobs.size >= 64
    )
      throw new ResultDownloadUnavailableError();
    const job: Job = { status: "preparing", touched: Date.now(), promise: Promise.resolve() };
    this.jobs.set(key, job);
    job.promise = (async () => {
      const target = await this.options.resolve(file);
      if (this.abort.signal.aborted) throw new ResultDownloadUnavailableError();
      if (target.status === "upload") {
        await (this.options.upload ?? uploadResultBlob)({
          workspaceRoot: this.options.workspaceRoot,
          file,
          target,
          signal: this.abort.signal,
        });
        if ((await this.options.resolve(file)).status !== "ready")
          throw new ResultDownloadUnavailableError();
      }
      job.status = "ready";
    })()
      .catch(() => {
        job.status = "failed";
      })
      .finally(() => {
        job.touched = Date.now();
      });
    return { status: "preparing" };
  }
  async download(file: ResultDownloadDescriptor): Promise<string> {
    const result = await this.options.resolve(file);
    if (result.status !== "ready") throw new ResultDownloadUnavailableError();
    return result.url;
  }
  async close() {
    this.abort.abort();
    await Promise.allSettled([...this.jobs.values()].map((job) => job.promise));
    this.jobs.clear();
  }
}
