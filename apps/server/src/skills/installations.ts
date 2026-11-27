import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { curatedSkillCatalog } from "@tutti/shared/domain";
import type { SkillProjection } from "@tutti/shared/schemas/api";
import { SkillServiceError } from "./errors.js";
import {
  MAX_SKILL_DIRECTORY_DEPTH,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_FILE_COUNT,
  MAX_SKILL_TOTAL_UNCOMPRESSED_BYTES,
} from "./constants.js";

export const INSTALL_RECORD = ".tenso-install.json";
type Installation = NonNullable<SkillProjection["installation"]>;
type Record = { installation: Installation; content_hash: string };
const hashPattern = /^[a-f0-9]{64}$/u;

function safeBytes(path: string, limit: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.size > limit)
      throw new SkillServiceError("read_limit_exceeded", "Skill cannot be verified");
    const bytes = Buffer.alloc(Math.min(before.size + 1, limit + 1));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) break;
      offset += count;
    }
    const content = bytes.subarray(0, offset);
    const after = fstatSync(fd);
    if (
      content.length > limit ||
      content.length !== before.size ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      throw new SkillServiceError("skill_state_changed", "Skill changed while being read");
    return content;
  } finally {
    closeSync(fd);
  }
}

function assertDirectory(path: string) {
  if (!lstatSync(path).isDirectory())
    throw new SkillServiceError("validation_failed", "Skill directory is invalid");
}

/** Full tree verification is performed only for detail / explicit mutations, never polling lists. */
export function skillContentHash(root: string, name: string): string {
  assertDirectory(root);
  const directory = join(root, name);
  assertDirectory(directory);
  const hash = createHash("sha256");
  let count = 0;
  let total = 0;
  const walk = (relative: string, depth: number) => {
    if (depth > MAX_SKILL_DIRECTORY_DEPTH)
      throw new SkillServiceError("read_limit_exceeded", "Skill too deep");
    const parent = join(directory, relative);
    assertDirectory(parent);
    for (const entry of readdirSync(parent).sort()) {
      if (!relative && entry === INSTALL_RECORD) continue;
      if (++count > MAX_SKILL_FILE_COUNT)
        throw new SkillServiceError("read_limit_exceeded", "Skill too large");
      const path = relative ? `${relative}/${entry}` : entry;
      const absolute = join(directory, path);
      const stat = lstatSync(absolute);
      if (stat.isDirectory()) {
        walk(path, depth + 1);
        continue;
      }
      if (!stat.isFile())
        throw new SkillServiceError("validation_failed", "Skill contains an unsupported file");
      total += stat.size;
      if (total > MAX_SKILL_TOTAL_UNCOMPRESSED_BYTES)
        throw new SkillServiceError("read_limit_exceeded", "Skill too large");
      const bytes = safeBytes(absolute, MAX_SKILL_FILE_BYTES);
      hash.update(JSON.stringify([path, !!(stat.mode & 0o111), bytes.length]));
      hash.update(bytes);
    }
  };
  walk("", 0);
  return hash.digest("hex");
}

export function readSkillInstallation(
  root: string,
  name: string,
  contentHash?: string,
): Record | undefined {
  try {
    assertDirectory(root);
    assertDirectory(join(root, name));
    const record = JSON.parse(
      safeBytes(join(root, name, INSTALL_RECORD), 4096).toString("utf8"),
    ) as Record;
    if (
      !hashPattern.test(record.content_hash) ||
      !hashPattern.test(record.installation.package_sha256)
    )
      return;
    if (record.installation.source === "import")
      return {
        content_hash: record.content_hash,
        installation: { source: "import", package_sha256: record.installation.package_sha256 },
      };
    const entry = curatedSkillCatalog.find(
      (item) => item.name === name && item.sha256 === record.installation.package_sha256,
    );
    // Older catalog revisions remain displayable, but are not treated as a current curated package.
    if (
      record.installation.source === "catalog" &&
      typeof record.installation.version === "string" &&
      record.installation.version.length <= 80 &&
      typeof record.installation.repository === "string" &&
      /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(record.installation.repository) &&
      typeof record.installation.upstream_revision === "string" &&
      /^[a-f0-9]{40}$/u.test(record.installation.upstream_revision)
    ) {
      return {
        content_hash: record.content_hash,
        installation: {
          source: "catalog",
          package_sha256: record.installation.package_sha256,
          version: entry?.version ?? record.installation.version,
          repository: entry?.repository ?? record.installation.repository,
          upstream_revision: entry?.revision ?? record.installation.upstream_revision,
        },
      };
    }
  } catch {
    /* Unmanaged / old installations are not falsely attributed to the catalog. */
  }
  const entry = curatedSkillCatalog.find((item) => item.name === name);
  const release = entry?.releases.find((item) => item.contentSha256 === contentHash);
  return release
    ? {
        content_hash: release.contentSha256,
        installation: {
          source: "catalog",
          package_sha256: release.sha256,
          version: release.version,
          repository: release.repository,
          upstream_revision: release.revision,
        },
      }
    : undefined;
}

export function writeSkillInstallation(
  root: string,
  name: string,
  packageHash: string,
  catalogId?: string,
) {
  const entry =
    catalogId === undefined
      ? undefined
      : curatedSkillCatalog.find(
          (item) => item.name === catalogId && item.name === name && item.sha256 === packageHash,
        );
  if (catalogId !== undefined && !entry)
    throw new SkillServiceError(
      "skill_catalog_changed",
      "Catalog package is not supported by this Host",
    );
  const installation: Installation = entry
    ? {
        source: "catalog",
        package_sha256: packageHash,
        version: entry.version,
        repository: entry.repository,
        upstream_revision: entry.revision,
      }
    : { source: "import", package_sha256: packageHash };
  writeFileSync(
    join(root, name, INSTALL_RECORD),
    JSON.stringify({ installation, content_hash: skillContentHash(root, name) }),
    { flag: "wx", mode: 0o600 },
  );
}

export function assertSkillRevision(
  root: string,
  name: string,
  expected: string | null,
  protectLocalChanges = false,
  replacing = true,
) {
  const directory = join(root, name);
  if (!existsSync(directory)) {
    if (expected !== null) throw new SkillServiceError("skill_state_changed", "Skill was removed");
    return;
  }
  if (expected === null) throw new SkillServiceError("skill_state_changed", "Skill already exists");
  const current = skillContentHash(root, name);
  if (current !== expected) throw new SkillServiceError("skill_state_changed", "Skill changed");
  const record = readSkillInstallation(root, name, current);
  if (replacing && record && record.content_hash !== current)
    throw new SkillServiceError("skill_locally_modified", "Keep local changes");
  if (protectLocalChanges) {
    if (!record || record.installation.source !== "catalog" || record.content_hash !== current)
      throw new SkillServiceError("skill_locally_modified", "Keep local changes");
  }
}

const activeMutations = new Set<string>();
/** The project has one Host. Synchronous commit and CAS serialize all browser clients. */
export function withSkillMutation<T>(root: string, operation: () => T): T {
  assertDirectory(root);
  if (activeMutations.has(root))
    throw new SkillServiceError("skill_state_changed", "Another skill operation is active");
  activeMutations.add(root);
  try {
    return operation();
  } finally {
    activeMutations.delete(root);
  }
}
