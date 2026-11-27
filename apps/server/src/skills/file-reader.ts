import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { join, resolve } from "node:path";

import { SKILL_MD_FILE_NAME } from "./constants.js";
import { SkillServiceError } from "./errors.js";
import { decodeSkillMarkdown, isValidSkillName } from "./metadata.js";

function unsafePath(): never {
  throw new SkillServiceError("validation_failed", "Skill path is not a regular project skill");
}

export function skillReadLimitExceeded(): never {
  throw new SkillServiceError("read_limit_exceeded", "Skill read exceeds the supported limit");
}

function mapReadError(error: unknown): never {
  if (error instanceof SkillServiceError) throw error;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") {
    throw new SkillServiceError("skill_not_found", "Skill does not exist");
  }
  throw new SkillServiceError("filesystem_error", "Skill could not be read");
}

function realDirectory(path: string): string {
  if (!lstatSync(path).isDirectory()) unsafePath();
  return realpathSync(path);
}

function resolveSkillFile(root: string, name: string): string {
  const realRoot = realDirectory(resolve(root));
  const directory = join(realRoot, name);
  if (realDirectory(directory) !== directory) unsafePath();
  const file = join(directory, SKILL_MD_FILE_NAME);
  if (!lstatSync(file).isFile() || realpathSync(file) !== file) unsafePath();
  return file;
}

function sameFile(left: Stats, right: Stats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

/** Read from one checked descriptor; never follow a SKILL.md symlink or block on a FIFO. */
export function readSkillFile(input: {
  root: string;
  name: string;
  maxBytes: number;
  metadataOnly?: boolean;
}): { markdown: string; updatedAt: string } {
  if (!isValidSkillName(input.name)) {
    throw new SkillServiceError("invalid_skill_name", "Skill name is invalid");
  }
  let fd: number | undefined;
  try {
    const file = resolveSkillFile(input.root, input.name);
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd);
    if (!before.isFile() || !sameFile(before, lstatSync(file))) unsafePath();
    if (!input.metadataOnly && before.size > input.maxBytes) skillReadLimitExceeded();
    const buffer = Buffer.alloc(Math.min(before.size, input.maxBytes) + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, length);
      if (read === 0) break;
      length += read;
    }
    if (
      !sameFile(before, fstatSync(fd)) ||
      resolveSkillFile(input.root, input.name) !== file ||
      !sameFile(before, lstatSync(file))
    ) {
      throw new SkillServiceError("filesystem_error", "Skill changed while being read");
    }
    const bytes = buffer.subarray(0, length);
    const text = decodeSkillMarkdown(bytes, input.metadataOnly === true && before.size > length);
    if (input.metadataOnly) {
      // Frontmatter syntax stays owned by metadata.ts. Only its bounded prefix is decoded.
      const prefix = text.replace(/\r\n/gu, "\n");
      const end = prefix.startsWith("---\n") ? prefix.indexOf("\n---", 4) : -1;
      if (end !== -1) {
        const metadata = prefix.slice(0, end + 4);
        if (Buffer.byteLength(metadata) > input.maxBytes) skillReadLimitExceeded();
        return { markdown: metadata, updatedAt: before.mtime.toISOString() };
      }
    }
    if (length > input.maxBytes) skillReadLimitExceeded();
    return { markdown: text, updatedAt: before.mtime.toISOString() };
  } catch (error) {
    return mapReadError(error);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Bound enumeration before collecting names; a limit never returns a partial list. */
export function listSkillDirectories(root: string, maxEntries = Infinity): string[] {
  try {
    const realRoot = realDirectory(resolve(root));
    const directory = opendirSync(realRoot);
    const names: string[] = [];
    let count = 0;
    try {
      for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
        if (++count > maxEntries) skillReadLimitExceeded();
        if (entry.isDirectory() && isValidSkillName(entry.name)) names.push(entry.name);
      }
    } finally {
      directory.closeSync();
    }
    if (realDirectory(resolve(root)) !== realRoot) unsafePath();
    return names.sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    return mapReadError(error);
  }
}
