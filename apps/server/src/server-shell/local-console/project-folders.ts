import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import Database from "better-sqlite3";
import { LocalConsoleProjectError } from "./project-service.js";

export const defaultProjectsDirectory = () => join(homedir(), "Tenso");

export type CreateProjectFolderInput = {
  request_ref: string;
  display_name: string;
  parent_directory?: string;
};

export function projectFolderName(displayName: string): string {
  // Preserve human-readable names, including Chinese. Never interpret a name as a path.
  let name = Array.from(displayName.normalize("NFKC").trim())
    .slice(0, 80)
    .join("")
    .replace(/[\p{Cc}<>:"/\\|?*]/gu, "-")
    .replace(/^[. ]+|[. ]+$/gu, "");
  while (Buffer.byteLength(name) > 200) name = Array.from(name).slice(0, -1).join("");
  return !name
    ? "project"
    : /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name)
      ? `project-${name}`
      : name;
}

function failure(code: string, message: string, status = 422): never {
  throw new LocalConsoleProjectError(code, message, status);
}

/** Machine-local allocation receipts only; never opens a project database or creates Git state. */
export function createProjectFolder(options: {
  tuttiHome: string;
  input: CreateProjectFolderInput;
  defaultDirectory?: string;
}): { workspace_path: string } {
  const { input } = options;
  const name = input.display_name.trim();
  if (!/^idem_[0-9A-HJKMNP-TV-Z]{26}$/u.test(input.request_ref) || !name || name.length > 80)
    failure("project_folder_input_invalid", "Enter a project name before creating it.");
  const selected = input.parent_directory?.trim();
  if (selected !== undefined && (!selected || !isAbsolute(selected)))
    failure("project_folder_invalid", "Choose an existing location using its full folder path.");
  const defaultDirectory = options.defaultDirectory ?? defaultProjectsDirectory();
  const requestedParent = selected ?? defaultDirectory;
  const fingerprint = JSON.stringify([name, requestedParent]);
  let db: Database.Database | undefined;
  try {
    mkdirSync(options.tuttiHome, { recursive: true, mode: 0o700 });
    const receiptPath = join(options.tuttiHome, "project-folders.sqlite");
    try {
      closeSync(
        openSync(receiptPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const receiptStat = lstatSync(receiptPath);
    if (
      !receiptStat.isFile() ||
      receiptStat.isSymbolicLink() ||
      receiptStat.nlink !== 1 ||
      receiptStat.uid !== process.getuid?.() ||
      (receiptStat.mode & 0o077) !== 0
    )
      throw new Error("private receipt unavailable");
    db = new Database(receiptPath, { timeout: 1000 });
    db.exec(`CREATE TABLE IF NOT EXISTS folder_allocations (
      request_ref TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
      workspace_path TEXT NOT NULL, device INTEGER NOT NULL, inode INTEGER NOT NULL
    )`);
    db.exec("BEGIN IMMEDIATE");
    const saved = db
      .prepare("SELECT * FROM folder_allocations WHERE request_ref = ?")
      .get(input.request_ref) as
      | { fingerprint: string; workspace_path: string; device: number; inode: number }
      | undefined;
    if (saved) {
      if (saved.fingerprint !== fingerprint)
        failure(
          "project_folder_request_changed",
          "The project name or location changed. Start a new creation attempt.",
          409,
        );
      const stat = lstatSync(saved.workspace_path);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        stat.dev !== saved.device ||
        stat.ino !== saved.inode
      )
        failure(
          "project_folder_changed",
          "The prepared folder was moved or replaced. Choose a new location.",
          409,
        );
      db.exec("COMMIT");
      return { workspace_path: saved.workspace_path };
    }
    // Only the default location is created automatically. A custom location must already exist.
    if (selected === undefined && !existsSync(defaultDirectory))
      mkdirSync(defaultDirectory, { mode: 0o755 });
    const parent = realpathSync(requestedParent);
    if (!lstatSync(parent).isDirectory()) throw new Error("location unavailable");
    const privateRoot = realpathSync(options.tuttiHome);
    const rel = relative(privateRoot, parent);
    if (rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel)))
      failure(
        "project_folder_invalid",
        "Choose a location outside Tenso's private application data.",
      );
    for (let index = 1; index <= 10_000; index++) {
      const path = join(parent, projectFolderName(name) + (index === 1 ? "" : `-${index}`));
      try {
        mkdirSync(path, { mode: 0o755 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
      const stat = lstatSync(path);
      db.prepare("INSERT INTO folder_allocations VALUES (?, ?, ?, ?, ?)").run(
        input.request_ref,
        fingerprint,
        path,
        stat.dev,
        stat.ino,
      );
      db.exec("COMMIT");
      return { workspace_path: path };
    }
    return failure(
      "project_folder_unavailable",
      "This location has too many projects with the same name. Choose another location.",
    );
  } catch (error) {
    if (error instanceof LocalConsoleProjectError) throw error;
    return failure(
      "project_folder_unavailable",
      "Tenso could not prepare the project folder. Check the location and its permissions, then try again.",
    );
  } finally {
    db?.close();
  }
}
