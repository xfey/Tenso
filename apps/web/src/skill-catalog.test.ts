import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { downloadCatalogAsset } from "./skill-catalog.js";

const body = new TextEncoder().encode("verified skill archive");
const asset = {
  url: "/assets/fixed.zip",
  size: body.length,
  sha256: createHash("sha256").update(body).digest("hex"),
};
afterEach(() => vi.unstubAllGlobals());
describe("catalog download boundary", () => {
  it("returns exact verified bytes without credentials or redirects", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(body));
    vi.stubGlobal("fetch", fetcher);
    expect(await downloadCatalogAsset(asset)).toEqual(body);
    expect(fetcher).toHaveBeenCalledWith(
      asset.url,
      expect.objectContaining({ credentials: "omit", redirect: "error" }),
    );
  });
  it.each(["truncated", "oversized", "corrupt"])(
    "rejects a %s package before import",
    async (kind) => {
      const bytes =
        kind === "truncated"
          ? body.slice(1)
          : kind === "oversized"
            ? new Uint8Array(body.length + 1)
            : new Uint8Array(body.length);
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(bytes)));
      await expect(downloadCatalogAsset(asset)).rejects.toThrow("skill_download_integrity");
    },
  );
  it("rejects unavailable packages", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 })));
    await expect(downloadCatalogAsset(asset)).rejects.toThrow("unavailable");
  });
});
