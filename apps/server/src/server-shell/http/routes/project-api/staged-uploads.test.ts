import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createRelayProjectRef, createRelayUploadRef } from "@tutti/shared/ids";

import {
  downloadStagedUploadWithResolver,
  cleanupDownloadedStagedUpload,
} from "./staged-uploads.js";

afterEach(() => vi.unstubAllGlobals());

it("accepts a 100 MiB direct object, checks its complete digest and cleans it up", async () => {
  const chunk = Buffer.alloc(1024 * 1024, 65);
  const hash = createHash("sha256");
  for (let index = 0; index < 100; index++) hash.update(chunk);
  const expected = {
    upload_id: createRelayUploadRef(),
    file_name: "large.pdf",
    size_bytes: 100 * chunk.length,
    sha256: `sha256:${hash.digest("hex")}` as const,
  };
  let reads = 0;
  const fetch = vi.fn((_url: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method === "DELETE"
        ? new Response(null, { status: 204 })
        : new Response(
            new ReadableStream({
              pull(controller) {
                if (reads++ < 100) controller.enqueue(chunk);
                else controller.close();
              },
            }),
            { headers: { "content-length": String(expected.size_bytes) } },
          ),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const complete = vi.fn(() => Promise.resolve());
  const result = await downloadStagedUploadWithResolver({
    expected,
    purpose: "reference_file",
    resolveStagedUpload: () =>
      Promise.resolve({
        upload: {
          ...expected,
          relay_project_ref: createRelayProjectRef(),
          purpose: "reference_file",
          expires_at: "2099-01-01T00:00:00Z",
        },
        get: { method: "GET", url: "https://r2.example/direct" },
        delete: { method: "DELETE", url: "https://r2.example/direct" },
        complete,
      }),
  });
  expect(result.content.byteLength).toBe(expected.size_bytes);
  expect(result.content.at(-1)).toBe(65);
  await cleanupDownloadedStagedUpload(result);
  expect(complete).toHaveBeenCalledWith("completed");
  expect(fetch.mock.calls.every(([url]) => url === "https://r2.example/direct")).toBe(true);
  await expect(
    downloadStagedUploadWithResolver({
      expected: { ...expected, size_bytes: expected.size_bytes + 1 },
      purpose: "reference_file",
      resolveStagedUpload: () => {
        throw new Error("must reject before resolving");
      },
    }),
  ).rejects.toThrow("cannot exceed");
});
