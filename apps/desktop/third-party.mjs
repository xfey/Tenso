import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Keep corresponding sources beside the binary downloads for every released version.
export function prepareThirdPartySources({ root, here, version, resources }) {
  const records = JSON.parse(readFileSync(join(here, "third-party-sources.json"), "utf8"));
  const cache = join(root, ".cache/desktop/corresponding-sources");
  const output = join(here, "dist/shared");
  mkdirSync(cache, { recursive: true });
  mkdirSync(output, { recursive: true });
  const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  for (const item of records) {
    const path = join(cache, item.file);
    if (!existsSync(path) || sha(path) !== item.sha256) {
      const result = spawnSync(
        "/usr/bin/curl",
        ["-fsSL", "--retry", "2", "--max-time", "180", item.url, "-o", path],
        { stdio: "inherit" },
      );
      if (result.status !== 0) throw new Error(`Missing corresponding source: ${item.file}`);
    }
    if (sha(path) !== item.sha256) throw new Error(`Source checksum mismatch: ${item.file}`);
  }
  cpSync(join(here, "third-party-sources.json"), join(cache, "index.json"));
  cpSync(join(here, "THIRD-PARTY.md"), join(cache, "README.md"));
  const filename = `Tenso-third-party-${version}.tar.gz`;
  const archive = join(output, filename);
  const indexHash = sha(join(cache, "index.json")) + sha(join(cache, "README.md"));
  const stamp = join(output, `${filename}.inputs`);
  if (!existsSync(archive) || !existsSync(stamp) || readFileSync(stamp, "utf8") !== indexHash) {
    const result = spawnSync(
      "/usr/bin/tar",
      ["-czf", archive, "-C", cache, "index.json", "README.md", ...records.map((r) => r.file)],
      { env: { ...process.env, COPYFILE_DISABLE: "1" }, stdio: "inherit" },
    );
    if (result.status !== 0) throw new Error("Cannot package corresponding sources");
    writeFileSync(stamp, indexHash);
  }
  mkdirSync(join(resources, "third-party"), { recursive: true });
  for (const file of [
    "Git-COPYING",
    "Git-Credential-Manager-LICENSE",
    "Git-LFS-LICENSE",
    "libvips-NOTICES",
  ])
    cpSync(join(cache, file), join(resources, "third-party", file));
  cpSync(join(here, "THIRD-PARTY.md"), join(resources, "third-party/README.md"));
  writeFileSync(
    join(resources, "third-party/SOURCES.txt"),
    `Corresponding sources and build scripts: ${filename}\nGenerated alongside this application in apps/desktop/dist/shared/.\nRedistributors must make the matching archive available beside their binary downloads.\nSHA-256: ${sha(archive)}\n`,
  );
  return { file: filename, sha256: sha(archive) };
}
