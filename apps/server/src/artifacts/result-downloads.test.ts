import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { describe, it, expect, vi } from "vitest";
import { ResultDownloadManager, uploadResultBlob } from "./result-downloads.js";
import type { ResultDownloadDescriptor } from "@tutti/shared/schemas/internal";

const file: ResultDownloadDescriptor = {
  blob_oid: "a".repeat(40),
  size_bytes: 4,
  file_name: "report.txt",
};
const ready = {
  status: "ready" as const,
  url: "https://objects.example/file",
  expires_at: "2026-10-15T12:00:00Z",
};
const target = { status: "upload" as const, url: "https://objects.example/file", headers: {} };

describe("completed result direct downloads", () => {
  it("streams the immutable Git blob, including empty and >16 MB files, without reading changed worktree bytes", async () => {
    const root = mkdtempSync(join(tmpdir(), "tenso-download-"));
    execFileSync("git", ["init", "-q", root]);
    let hash = "",
      count = 0;
    const server = createServer((req, res) => {
      void (async () => {
        const digest = createHash("sha256");
        count = 0;
        for await (const chunk of req as AsyncIterable<Buffer>) {
          count += chunk.length;
          digest.update(chunk);
        }
        hash = digest.digest("hex");
        res.writeHead(200).end();
      })().catch(() => {
        res.writeHead(500).end();
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      for (const size of [0, 17 * 1024 * 1024]) {
        const content = Buffer.alloc(size, 83);
        writeFileSync(join(root, "report.bin"), content);
        const oid = execFileSync("git", ["hash-object", "-w", "report.bin"], {
          cwd: root,
          encoding: "utf8",
        }).trim();
        writeFileSync(join(root, "report.bin"), "unaccepted replacement");
        await uploadResultBlob({
          workspaceRoot: root,
          file: { blob_oid: oid, size_bytes: size, file_name: "report.bin" },
          target: {
            ...target,
            url: `http://127.0.0.1:${(server.address() as { port: number }).port}/object`,
            headers: { "content-length": String(size) },
          },
          signal: new AbortController().signal,
          fetch: async (url, init) => {
            await new Promise((resolve) => setTimeout(resolve, 100));
            return fetch(url, init);
          },
        });
        expect(count).toBe(size);
        expect(hash).toBe(createHash("sha256").update(content).digest("hex"));
      }
      await expect(
        uploadResultBlob({
          workspaceRoot: root,
          file,
          target,
          signal: AbortSignal.abort(),
          fetch: vi.fn().mockRejectedValue(new Error("private url")),
        }),
      ).rejects.toThrow("The file could not be prepared");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("deduplicates preparation, reuses R2, and rechecks availability on every explicit download", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const resolve = vi.fn().mockResolvedValueOnce(target).mockResolvedValue(ready);
    const upload = vi.fn(async () => {
      await gate;
    });
    const manager = new ResultDownloadManager({ workspaceRoot: "/unused", resolve, upload });
    try {
      expect(manager.prepare(file)).toEqual({ status: "preparing" });
      manager.prepare(file);
      await Promise.resolve();
      expect(upload).toHaveBeenCalledTimes(1);
      release();
      await vi.waitFor(() => expect(manager.status(file).status).toBe("ready"));
      expect(await manager.download(file)).toBe(ready.url);
      manager.prepare(file);
      await vi.waitFor(() => expect(manager.status(file).status).toBe("ready"));
      expect(upload).toHaveBeenCalledTimes(1);
      resolve.mockResolvedValue(target);
      await expect(manager.download(file)).rejects.toThrow("could not be prepared");
    } finally {
      await manager.close();
    }
  });
  it("returns a safe failed state and permits a fresh retry without leaking signed URLs", async () => {
    const resolve = vi
      .fn()
      .mockRejectedValueOnce(new Error("https://secret.example/signed"))
      .mockResolvedValue(ready);
    const manager = new ResultDownloadManager({ workspaceRoot: "/unused", resolve });
    manager.prepare(file);
    await vi.waitFor(() => expect(manager.status(file)).toEqual({ status: "failed" }));
    manager.prepare(file);
    await vi.waitFor(() => expect(manager.status(file)).toEqual({ status: "ready" }));
    await manager.close();
    expect(() => manager.prepare(file)).toThrow("could not be prepared");
  });
  it("bounds uploads and cancels pending streams on shutdown", async () => {
    const upload = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      throw new Error("cancelled");
    });
    const manager = new ResultDownloadManager({
      workspaceRoot: "/unused",
      resolve: () => Promise.resolve(target),
      upload,
    });
    manager.prepare(file);
    manager.prepare({ ...file, blob_oid: "b".repeat(40) });
    expect(() => manager.prepare({ ...file, blob_oid: "c".repeat(40) })).toThrow(
      "could not be prepared",
    );
    await Promise.resolve();
    await manager.close();
    expect(upload).toHaveBeenCalledTimes(2);
  });
});
