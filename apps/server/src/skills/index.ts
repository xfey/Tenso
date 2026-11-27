import { createHash } from "node:crypto";
import {
  assertSkillRevision,
  INSTALL_RECORD,
  readSkillInstallation,
  skillContentHash,
  withSkillMutation,
  writeSkillInstallation,
} from "./installations.js";
import { existsSync, mkdtempSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import type { ProjectId } from "@tutti/shared/ids";
import type { SkillDetailProjection, SkillProjection } from "@tutti/shared/schemas/api";

import {
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_PREVIEW_BYTES,
  MAX_SKILL_PREVIEW_METADATA_BYTES,
  MAX_SKILL_PREVIEW_SCAN_ENTRIES,
  MAX_SKILL_PREVIEW_ITEMS,
  MAX_SKILL_PREVIEW_LIST_BYTES,
  USER_SKILLS_DIRECTORY_NAME,
} from "./constants.js";
import { SkillServiceError } from "./errors.js";
import { listSkillDirectories, readSkillFile, skillReadLimitExceeded } from "./file-reader.js";
import { isValidSkillName, parseSkillMarkdown, type ParsedSkillMarkdown } from "./metadata.js";
import {
  prepareUserSkillZipImport,
  writeCandidateFiles,
  type UserSkillImportPlan,
} from "./zip-import.js";

export {
  MAX_SKILL_DIRECTORY_DEPTH,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_FILE_COUNT,
  MAX_SKILL_TOTAL_UNCOMPRESSED_BYTES,
  MAX_SKILL_ZIP_BYTES,
  SKILL_MD_FILE_NAME,
  USER_SKILLS_DIRECTORY_NAME,
} from "./constants.js";
export { SkillServiceError } from "./errors.js";
export type { SkillServiceErrorCode } from "./errors.js";
export { isValidSkillName, parseSkillMarkdown } from "./metadata.js";
export type { ParsedSkillMarkdown } from "./metadata.js";
export { prepareUserSkillZipImport } from "./zip-import.js";
export type { UserSkillImportPlan } from "./zip-import.js";

export type UserSkillImportDisposition =
  | { kind: "created"; skill_name: string }
  | { kind: "replaced"; skill_name: string };

export type UserSkillDeleteDisposition =
  | { kind: "deleted"; skill_name: string }
  | { kind: "not_found"; skill_name: string };

export type UserSkillImportResult = {
  disposition: UserSkillImportDisposition;
  skill: SkillDetailProjection;
};

export type UserSkillReadOptions = { mode?: "full" | "preview" };

export function getProjectUserSkillsRoot(tuttiHome: string, projectId: ProjectId): string {
  return join(tuttiHome, "projects", projectId, USER_SKILLS_DIRECTORY_NAME);
}

function assertValidSkillName(skillName: string): void {
  if (!isValidSkillName(skillName)) {
    throw new SkillServiceError("invalid_skill_name", "Skill name is invalid");
  }
}

function ensureInside(parent: string, child: string): void {
  const parentPath = resolve(parent);
  const childPath = resolve(child);
  if (childPath !== parentPath && !childPath.startsWith(`${parentPath}/`)) {
    throw new SkillServiceError("validation_failed", "Skill path is invalid");
  }
}

function skillDirectory(userSkillsRoot: string, skillName: string): string {
  assertValidSkillName(skillName);
  const directory = join(userSkillsRoot, skillName);
  ensureInside(userSkillsRoot, directory);
  return directory;
}

function toSkillProjection(options: {
  metadata: ParsedSkillMarkdown;
  updatedAt?: string;
}): SkillProjection {
  return {
    name: options.metadata.name,
    description: options.metadata.description,
    ...(options.metadata.short_description === undefined
      ? {}
      : { short_description: options.metadata.short_description }),
    enabled: true,
    source: "user",
    ...(options.updatedAt === undefined ? {} : { updated_at: options.updatedAt }),
  };
}

function readSkillProjection(root: string, name: string, preview: boolean): SkillProjection {
  const file = readSkillFile({
    root,
    name,
    maxBytes: preview ? MAX_SKILL_PREVIEW_METADATA_BYTES : MAX_SKILL_FILE_BYTES,
    metadataOnly: preview,
  });
  const installation = preview ? undefined : readSkillInstallation(root, name)?.installation;
  return {
    ...toSkillProjection({
      metadata: parseSkillMarkdown(file.markdown),
      updatedAt: file.updatedAt,
    }),
    ...(installation ? { installation } : {}),
  };
}

export function listUserSkills(
  userSkillsRoot: string,
  options: UserSkillReadOptions = {},
): SkillProjection[] {
  const preview = options.mode === "preview";
  const items: SkillProjection[] = [];
  let responseBytes = Buffer.byteLength('{"items":[]}');
  for (const name of listSkillDirectories(
    userSkillsRoot,
    preview ? MAX_SKILL_PREVIEW_SCAN_ENTRIES : undefined,
  )) {
    try {
      const projection = readSkillProjection(userSkillsRoot, name, preview);
      if (projection.name === name) {
        responseBytes += Buffer.byteLength(JSON.stringify(projection)) + 1;
        if (
          preview &&
          (items.length >= MAX_SKILL_PREVIEW_ITEMS || responseBytes > MAX_SKILL_PREVIEW_LIST_BYTES)
        ) {
          skillReadLimitExceeded();
        }
        items.push(projection);
      }
    } catch (error) {
      if (preview && error instanceof SkillServiceError && error.code === "read_limit_exceeded")
        throw error;
      // Keep the management surface available even if a stale local directory is malformed.
    }
  }

  return items.sort((left, right) => left.name.localeCompare(right.name));
}

export function readUserSkill(
  userSkillsRoot: string,
  skillName: string,
  options: UserSkillReadOptions = {},
): SkillDetailProjection {
  const file = readSkillFile({
    root: userSkillsRoot,
    name: skillName,
    maxBytes: options.mode === "preview" ? MAX_SKILL_PREVIEW_BYTES : MAX_SKILL_FILE_BYTES,
  });
  const parsed = parseSkillMarkdown(file.markdown);
  if (parsed.name !== skillName) {
    throw new SkillServiceError("validation_failed", "Skill metadata is invalid");
  }
  return {
    ...toSkillProjection({
      metadata: parsed,
      updatedAt: file.updatedAt,
    }),
    skill_md: file.markdown,
    ...(options.mode === "preview" ? {} : skillManagementProjection(userSkillsRoot, skillName)),
  };
}

function skillManagementProjection(root: string, name: string) {
  const revision = skillContentHash(root, name);
  const record = readSkillInstallation(root, name, revision);
  return {
    revision,
    ...(record
      ? { installation: record.installation, locally_modified: revision !== record.content_hash }
      : {}),
  };
}

export async function importUserSkillZip(options: {
  userSkillsRoot: string;
  zipBuffer: Buffer;
  fileName: string;
}): Promise<UserSkillImportResult> {
  const plan = await prepareUserSkillZipImport({
    zipBuffer: options.zipBuffer,
    fileName: options.fileName,
  });
  return commitUserSkillImport({
    userSkillsRoot: options.userSkillsRoot,
    plan,
    packageHash: createHash("sha256").update(options.zipBuffer).digest("hex"),
  });
}

type CommitOptions = {
  userSkillsRoot: string;
  plan: UserSkillImportPlan;
  packageHash?: string;
  expectedRevision?: string | null;
  expectedName?: string;
  catalogId?: string;
};
export function commitUserSkillImport(options: CommitOptions): UserSkillImportResult {
  mkdirSync(options.userSkillsRoot, { recursive: true, mode: 0o700 });
  return withSkillMutation(options.userSkillsRoot, () => commitImport(options));
}
function commitImport(options: CommitOptions): UserSkillImportResult {
  const candidate = options.plan;
  mkdirSync(options.userSkillsRoot, { recursive: true, mode: 0o700 });

  const destination = skillDirectory(options.userSkillsRoot, candidate.skillName);
  const existed = existsSync(destination);
  const expected =
    options.expectedName !== undefined && options.expectedName !== candidate.skillName
      ? null
      : options.expectedRevision;
  if (expected !== undefined)
    assertSkillRevision(
      options.userSkillsRoot,
      candidate.skillName,
      expected,
      options.catalogId !== undefined && existed,
    );
  const tempParent = mkdtempSync(join(options.userSkillsRoot, ".import-"));
  const tempSkillRoot = join(tempParent, candidate.skillName);
  const backupPath = join(
    options.userSkillsRoot,
    `.trash-${candidate.skillName}-${process.pid}-${Date.now()}`,
  );

  try {
    if (
      candidate.files.some(
        (file) =>
          (candidate.rootPrefix ? file.path.slice(candidate.rootPrefix.length + 1) : file.path) ===
          INSTALL_RECORD,
      )
    )
      throw new SkillServiceError("validation_failed", "Reserved installation record");
    writeCandidateFiles(tempSkillRoot, candidate);
    if (options.packageHash)
      writeSkillInstallation(
        tempParent,
        candidate.skillName,
        options.packageHash,
        options.catalogId,
      );
    if (expected !== undefined)
      assertSkillRevision(
        options.userSkillsRoot,
        candidate.skillName,
        expected,
        options.catalogId !== undefined && existed,
      );
    if (existed) {
      renameSync(destination, backupPath);
    }
    try {
      renameSync(tempSkillRoot, destination);
    } catch (error) {
      if (existed) {
        renameSync(backupPath, destination);
      }
      throw error;
    }
    if (existed) {
      rmSync(backupPath, { recursive: true, force: true });
    }
  } catch (error) {
    rmSync(tempParent, { recursive: true, force: true });
    if (error instanceof SkillServiceError) {
      throw error;
    }
    throw new SkillServiceError("filesystem_error", "Failed to import skill");
  }

  rmSync(tempParent, { recursive: true, force: true });

  return {
    disposition: {
      kind: existed ? "replaced" : "created",
      skill_name: candidate.skillName,
    },
    skill: readUserSkill(options.userSkillsRoot, candidate.skillName),
  };
}

export function deleteUserSkill(
  userSkillsRoot: string,
  skillName: string,
  expectedRevision?: string,
): UserSkillDeleteDisposition {
  if (!existsSync(userSkillsRoot)) return { kind: "not_found", skill_name: skillName };
  return withSkillMutation(userSkillsRoot, () =>
    deleteSkill(userSkillsRoot, skillName, expectedRevision),
  );
}
function deleteSkill(
  userSkillsRoot: string,
  skillName: string,
  expectedRevision?: string,
): UserSkillDeleteDisposition {
  const directory = skillDirectory(userSkillsRoot, skillName);
  if (!existsSync(directory)) {
    return { kind: "not_found", skill_name: skillName };
  }
  if (!statSync(directory).isDirectory()) {
    throw new SkillServiceError("validation_failed", "Skill path is invalid");
  }

  if (expectedRevision !== undefined)
    assertSkillRevision(userSkillsRoot, skillName, expectedRevision, false, false);
  rmSync(directory, { recursive: true, force: true });
  return { kind: "deleted", skill_name: skillName };
}
