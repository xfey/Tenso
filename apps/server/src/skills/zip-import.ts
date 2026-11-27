import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";

import * as yauzl from "yauzl";

import {
  MAX_SKILL_DIRECTORY_DEPTH,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_FILE_COUNT,
  MAX_SKILL_TOTAL_UNCOMPRESSED_BYTES,
  MAX_SKILL_ZIP_BYTES,
  SKILL_MD_FILE_NAME,
} from "./constants.js";
import { SkillServiceError } from "./errors.js";
import {
  decodeSkillMarkdown,
  isValidSkillName,
  parseSkillMarkdown,
  type ParsedSkillMarkdown,
} from "./metadata.js";

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_REGULAR_FILE = 0o100000;
const UNIX_DIRECTORY = 0o040000;
const UNIX_SYMLINK = 0o120000;
const INSTALL_FILE_MODE = 0o600;
const INSTALL_EXECUTABLE_FILE_MODE = 0o700;

export type BufferedZipFileEntry = {
  path: string;
  data: Buffer;
  mode: number;
};

type BufferedZipEntry = BufferedZipFileEntry | { path: string; directory: true; mode: number };
type ZipEntryMetadata =
  | { path: string; directory: true; mode: number }
  | { path: string; directory: false; mode: number };

export type UserSkillImportPlan = {
  skillName: string;
  rootPrefix: string;
  files: BufferedZipFileEntry[];
  metadata: ParsedSkillMarkdown;
};

export async function prepareUserSkillZipImport(options: {
  zipBuffer: Buffer;
  fileName: string;
}): Promise<UserSkillImportPlan> {
  validateZipUpload(options.zipBuffer);
  if (!options.fileName.toLowerCase().endsWith(".zip")) {
    throw new SkillServiceError("validation_failed", "Skill upload must be a zip file");
  }

  const entries = await readZipEntries(options.zipBuffer);
  return buildImportCandidate(entries);
}

export function writeCandidateFiles(destinationRoot: string, candidate: UserSkillImportPlan): void {
  mkdirSync(destinationRoot, { recursive: true, mode: 0o700 });
  for (const file of candidate.files) {
    const relativePath =
      candidate.rootPrefix === "" ? file.path : file.path.slice(candidate.rootPrefix.length + 1);
    if (relativePath === "" || (relativePath === file.path && candidate.rootPrefix !== "")) {
      throw new SkillServiceError("validation_failed", "Skill zip path is invalid");
    }

    const destination = join(destinationRoot, relativePath);
    ensureInside(destinationRoot, destination);
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    writeFileSync(destination, file.data, { mode: installModeForEntry(file.mode) });
  }
}

function ensureInside(parent: string, child: string): void {
  const parentPath = resolve(parent);
  const childPath = resolve(child);
  if (childPath !== parentPath && !childPath.startsWith(`${parentPath}/`)) {
    throw new SkillServiceError("validation_failed", "Skill path is invalid");
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function validateZipUpload(zipBuffer: Buffer): void {
  if (zipBuffer.byteLength === 0 || zipBuffer.byteLength > MAX_SKILL_ZIP_BYTES) {
    throw new SkillServiceError("invalid_zip", "Skill zip is invalid");
  }
  if (zipBuffer.subarray(0, 4).compare(ZIP_MAGIC) !== 0) {
    throw new SkillServiceError("invalid_zip", "Skill zip is invalid");
  }
}

async function readZipEntries(zipBuffer: Buffer): Promise<BufferedZipEntry[]> {
  const zipFile = await openZipFromBuffer(zipBuffer);
  const entries: BufferedZipEntry[] = [];
  let totalUncompressedBytes = 0;

  try {
    return await new Promise((resolvePromise, rejectPromise) => {
      function reject(error: unknown): void {
        zipFile.close();
        rejectPromise(toError(error));
      }

      zipFile.on("entry", (entry: yauzl.Entry) => {
        try {
          const metadata = validateZipEntry(entry);
          if (entries.length >= MAX_SKILL_FILE_COUNT) {
            throw new SkillServiceError("validation_failed", "Skill zip has too many files");
          }
          if (entry.uncompressedSize > MAX_SKILL_FILE_BYTES) {
            throw new SkillServiceError("validation_failed", "Skill file is too large");
          }
          totalUncompressedBytes += entry.uncompressedSize;
          if (totalUncompressedBytes > MAX_SKILL_TOTAL_UNCOMPRESSED_BYTES) {
            throw new SkillServiceError("validation_failed", "Skill zip is too large");
          }

          if (metadata.directory) {
            entries.push(metadata);
            zipFile.readEntry();
            return;
          }

          zipFile.openReadStream(entry, (error, stream) => {
            if (error !== null || stream === undefined) {
              reject(error ?? new SkillServiceError("invalid_zip", "Skill zip is invalid"));
              return;
            }

            collectStream(stream)
              .then((data) => {
                entries.push({ path: metadata.path, mode: metadata.mode, data });
                zipFile.readEntry();
              })
              .catch(reject);
          });
        } catch (error) {
          reject(error);
        }
      });

      zipFile.once("end", () => {
        zipFile.close();
        if (entries.length === 0) {
          rejectPromise(new SkillServiceError("invalid_zip", "Skill zip is empty"));
          return;
        }
        resolvePromise(entries);
      });
      zipFile.once("error", (error) => reject(error));
      zipFile.readEntry();
    });
  } catch (error) {
    if (error instanceof SkillServiceError) {
      throw error;
    }
    if (isYauzlPathValidationError(error)) {
      throw new SkillServiceError("validation_failed", "Skill zip path is invalid");
    }
    throw new SkillServiceError("invalid_zip", "Skill zip is invalid");
  }
}

function isYauzlPathValidationError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message.includes("invalid relative path") ||
    error.message.includes("absolute path") ||
    error.message.includes("invalid characters in fileName")
  );
}

async function openZipFromBuffer(zipBuffer: Buffer): Promise<yauzl.ZipFile> {
  return await new Promise((resolvePromise, rejectPromise) => {
    yauzl.fromBuffer(
      zipBuffer,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: false },
      (error, zipFile) => {
        if (error !== null || zipFile === undefined) {
          rejectPromise(new SkillServiceError("invalid_zip", "Skill zip is invalid"));
          return;
        }
        resolvePromise(zipFile);
      },
    );
  });
}

function validateZipEntry(entry: yauzl.Entry): ZipEntryMetadata {
  if (entry.isEncrypted()) {
    throw new SkillServiceError("validation_failed", "Encrypted skill zips are not supported");
  }
  validateZipPath(entry.fileName);
  const path = entry.fileName.replace(/\/+$/u, "");
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  const isDirectory = entry.fileName.endsWith("/");
  const fileType = mode & UNIX_FILE_TYPE_MASK;

  if (fileType === UNIX_SYMLINK) {
    throw new SkillServiceError("validation_failed", "Skill zip contains a symlink");
  }
  if (fileType !== 0 && fileType !== UNIX_REGULAR_FILE && fileType !== UNIX_DIRECTORY) {
    throw new SkillServiceError("validation_failed", "Skill zip contains a special file");
  }
  if (!isDirectory && fileType === UNIX_DIRECTORY) {
    throw new SkillServiceError("validation_failed", "Skill zip contains an invalid entry");
  }
  if (isDirectory) {
    return { path, directory: true, mode };
  }
  return { path, directory: false, mode };
}

function validateZipPath(path: string): void {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    /^[A-Za-z]:[\\/]/u.test(path) ||
    path.includes("\\") ||
    containsControlCharacter(path)
  ) {
    throw new SkillServiceError("validation_failed", "Skill zip path is invalid");
  }

  const normalized = path.replace(/\/+$/u, "");
  const segments = normalized.split("/");
  if (segments.length > MAX_SKILL_DIRECTORY_DEPTH) {
    throw new SkillServiceError("validation_failed", "Skill zip path is too deep");
  }
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new SkillServiceError("validation_failed", "Skill zip path is invalid");
    }
  }
}

function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f)) {
      return true;
    }
  }

  return false;
}

async function collectStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

function installModeForEntry(mode: number): number {
  return (mode & 0o111) === 0 ? INSTALL_FILE_MODE : INSTALL_EXECUTABLE_FILE_MODE;
}

function buildImportCandidate(entries: BufferedZipEntry[]): UserSkillImportPlan {
  const files = entries.filter((entry): entry is BufferedZipFileEntry => !("directory" in entry));
  if (files.length === 0) {
    throw new SkillServiceError("invalid_zip", "Skill zip is empty");
  }

  const rootSkill = files.find((entry) => entry.path === SKILL_MD_FILE_NAME);
  const rootPrefix =
    rootSkill === undefined ? inferSingleRoot(files.map((entry) => entry.path)) : "";
  const skillPath = rootPrefix === "" ? SKILL_MD_FILE_NAME : `${rootPrefix}/${SKILL_MD_FILE_NAME}`;
  const skillMd = files.find((entry) => entry.path === skillPath);
  if (skillMd === undefined) {
    throw new SkillServiceError("validation_failed", "SKILL.md is missing");
  }

  const metadata = parseSkillMarkdown(decodeSkillMarkdown(skillMd.data));
  if (rootPrefix !== "" && rootPrefix !== metadata.name) {
    throw new SkillServiceError("validation_failed", "Skill root does not match skill name");
  }

  return {
    skillName: metadata.name,
    rootPrefix,
    files,
    metadata,
  };
}

function inferSingleRoot(paths: string[]): string {
  const roots = new Set<string>();
  for (const path of paths) {
    const [root] = path.split("/");
    if (root === undefined || root === SKILL_MD_FILE_NAME) {
      throw new SkillServiceError("validation_failed", "Skill zip root is invalid");
    }
    roots.add(root);
  }
  if (roots.size !== 1) {
    throw new SkillServiceError("validation_failed", "Skill zip must contain one skill root");
  }

  const [root] = [...roots];
  if (root === undefined || !isValidSkillName(root)) {
    throw new SkillServiceError("validation_failed", "Skill root is invalid");
  }
  return root;
}
