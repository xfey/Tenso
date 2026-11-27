import { UserActionError } from "./action-errors.js";
import { curatedSkillCatalog as catalog } from "@tutti/shared/domain";

const packages = import.meta.glob<string>("../skill-catalog/packages/*.zip", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
});
const previews = import.meta.glob<string>("../skill-catalog/previews/*.md", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
});

export const skillCatalog = catalog.map((entry) => {
  const packageUrl = packages[`../skill-catalog/packages/${entry.name}.zip`];
  const previewUrl = previews[`../skill-catalog/previews/${entry.name}.md`];
  if (!packageUrl || !previewUrl) throw new Error(`Missing skill catalog asset: ${entry.name}`);
  return { ...entry, packageUrl, previewUrl };
});
export type CatalogSkill = (typeof skillCatalog)[number];

/** Only called with assets pinned in the shipped catalog; no user-supplied URLs. */
export async function downloadCatalogAsset(
  asset: { url: string; size: number; sha256: string },
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const timeout = AbortSignal.timeout(30_000);
  const response = await fetch(asset.url, {
    credentials: "omit",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok || !response.body) throw new UserActionError("skill_download_unavailable");
  const bytes = new Uint8Array(asset.size);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > bytes.byteLength)
        throw new UserActionError("skill_download_integrity");
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (offset !== asset.size || hash !== asset.sha256)
    throw new UserActionError("skill_download_integrity");
  return bytes;
}

export async function downloadCatalogSkill(
  skill: CatalogSkill,
  signal?: AbortSignal,
): Promise<File> {
  const bytes = await downloadCatalogAsset(
    { url: skill.packageUrl, size: skill.size, sha256: skill.sha256 },
    signal,
  );
  return new File([bytes], `${skill.name}.zip`, { type: "application/zip" });
}

export async function readCatalogPreview(
  skill: CatalogSkill,
  signal?: AbortSignal,
): Promise<string> {
  const bytes = await downloadCatalogAsset(
    { url: skill.previewUrl, size: skill.previewSize, sha256: skill.previewSha256 },
    signal,
  );
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
