import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const MAX_PRIVATE_BYTES = 32 * 1024;
const packageRoot = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));

export class ManagedLocalStateError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ManagedLocalStateError";
  }
}

function systemCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}
function unlinkIfPresent(path: string) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (systemCode(error) !== "ENOENT") throw error;
  }
}
export function isWithin(parent: string, target: string): boolean {
  const path = relative(parent, target);
  return path === "" || (!path.startsWith("../") && path !== ".." && !isAbsolute(path));
}
function guard<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof ManagedLocalStateError) throw error;
    throw new ManagedLocalStateError("managed_private_state_unavailable");
  }
}

// Ancestors such as /var -> /private/var may be OS aliases. The selected Home and
// every directory we own below it must be actual owner-only directories, not links.
export function ensureManagedPrivateRoot(tuttiHome: string, originHash: string): string {
  return guard(() => {
    if (!isAbsolute(tuttiHome) || !/^[a-f0-9]{64}$/.test(originHash))
      throw new ManagedLocalStateError("managed_private_directory_invalid");
    let ancestor = tuttiHome;
    while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) ancestor = dirname(ancestor);
    const proposed = join(realpathSync(ancestor), relative(ancestor, tuttiHome));
    if (isWithin(packageRoot, proposed))
      throw new ManagedLocalStateError("managed_state_in_repository");
    for (let path = proposed; dirname(path) !== path; path = dirname(path)) {
      if (existsSync(join(path, ".git")))
        throw new ManagedLocalStateError("managed_state_in_repository");
    }
    for (const path of [
      tuttiHome,
      join(tuttiHome, "credentials"),
      join(tuttiHome, "credentials", "managed"),
      join(tuttiHome, "credentials", "managed", originHash),
    ]) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      const stat = lstatSync(path);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        stat.uid !== process.getuid?.() ||
        stat.mode & 0o077
      )
        throw new ManagedLocalStateError("managed_private_directory_invalid");
    }
    return realpathSync(join(tuttiHome, "credentials", "managed", originHash));
  });
}

export class ManagedPrivateStore {
  readonly root: string;
  private readonly identity: { dev: number; ino: number };
  constructor(root: string) {
    // Normalize OS ancestor aliases, but do not accept a linked selected directory.
    if (guard(() => lstatSync(root).isSymbolicLink()))
      throw new ManagedLocalStateError("managed_private_directory_invalid");
    this.root = guard(() => realpathSync(root));
    this.identity = guard(() => this.checkRoot());
  }

  private checkRoot() {
    const stat = lstatSync(this.root);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077 ||
      realpathSync(this.root) !== this.root ||
      (this.identity !== undefined &&
        (stat.dev !== this.identity.dev || stat.ino !== this.identity.ino))
    )
      throw new ManagedLocalStateError("managed_private_directory_invalid");
    return { dev: stat.dev, ino: stat.ino };
  }

  private path(name: string): string {
    if (!/^[a-zA-Z0-9_-]{1,120}\.json$/.test(name))
      throw new ManagedLocalStateError("managed_record_name_invalid");
    return join(this.root, name);
  }

  read(name: string): unknown {
    return guard(() => {
      this.checkRoot();
      let fd: number;
      try {
        fd = openSync(
          this.path(name),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
      } catch (error) {
        if (systemCode(error) === "ENOENT") return null;
        throw error;
      }
      try {
        const stat = fstatSync(fd);
        if (
          !stat.isFile() ||
          stat.uid !== process.getuid?.() ||
          stat.mode & 0o077 ||
          stat.nlink !== 1 ||
          stat.size > MAX_PRIVATE_BYTES
        )
          throw new ManagedLocalStateError("managed_private_file_invalid");
        // A file can grow after fstat. Bound the allocation and every read as well.
        const bytes = Buffer.alloc(MAX_PRIVATE_BYTES + 1);
        let size = 0;
        while (size < bytes.length) {
          const count = readSync(fd, bytes, size, bytes.length - size, null);
          if (count === 0) break;
          size += count;
        }
        if (size > MAX_PRIVATE_BYTES)
          throw new ManagedLocalStateError("managed_private_file_invalid");
        return JSON.parse(bytes.toString("utf8", 0, size)) as unknown;
      } finally {
        closeSync(fd);
      }
    });
  }

  write(name: string, value: unknown, exclusive = false): boolean {
    return guard(() => {
      const path = this.path(name);
      const body = JSON.stringify(value) + "\n";
      if (Buffer.byteLength(body) > MAX_PRIVATE_BYTES)
        throw new ManagedLocalStateError("managed_private_file_invalid");
      // Validate an existing destination instead of overwriting an unknown / linked file.
      if (this.read(name) !== null && exclusive) return false;
      const temp = join(this.root, `.write-${randomBytes(16).toString("hex")}`);
      try {
        const fd = openSync(
          temp,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o600,
        );
        try {
          writeFileSync(fd, body);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        this.checkRoot();
        if (exclusive) {
          try {
            linkSync(temp, path);
          } catch (error) {
            if (systemCode(error) === "EEXIST") return false;
            throw error;
          }
        } else {
          renameSync(temp, path);
        }
      } finally {
        unlinkIfPresent(temp);
        this.syncDirectory();
      }
      return true;
    });
  }

  // SQLite is only an OS-released cross-process mutex here: no schema, metadata or
  // secrets are stored in it. Crash recovery never unlinks another process's lock.
  // This callback is intentionally synchronous: never hold it across network I/O.
  transaction<T>(run: () => T): T {
    return guard(() => {
      this.checkRoot();
      const path = join(this.root, "serialization.sqlite");
      try {
        const fd = openSync(
          path,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o600,
        );
        closeSync(fd);
      } catch (error) {
        if (systemCode(error) !== "EEXIST") throw error;
      }
      const stat = lstatSync(path);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.uid !== process.getuid?.() ||
        stat.mode & 0o077 ||
        stat.nlink !== 1
      )
        throw new ManagedLocalStateError("managed_private_file_invalid");
      const lock = new Database(path, { timeout: 1000 });
      try {
        lock.exec("BEGIN IMMEDIATE");
        const result = run();
        if (result && typeof result === "object" && "then" in result)
          throw new ManagedLocalStateError("managed_transaction_must_be_synchronous");
        lock.exec("COMMIT");
        return result;
      } catch (error) {
        if (systemCode(error) === "SQLITE_BUSY")
          throw new ManagedLocalStateError("managed_state_busy");
        throw error;
      } finally {
        lock.close();
      }
    });
  }

  // Separate per-model-session execution lease. Unlike the short journal mutex,
  // this lock deliberately spans one bounded model invocation. It stores no data,
  // fails immediately on contention, and is released by the OS if the Host dies.
  acquireExecutionLease(name: string): () => void {
    return guard(() => {
      if (!/^(model|workspace)-[a-f0-9]{64}$/.test(name))
        throw new ManagedLocalStateError("managed_record_name_invalid");
      this.checkRoot();
      const path = join(this.root, `${name}.sqlite`);
      try {
        const fd = openSync(
          path,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o600,
        );
        closeSync(fd);
      } catch (error) {
        if (systemCode(error) !== "EEXIST") throw error;
      }
      const stat = lstatSync(path);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.uid !== process.getuid?.() ||
        stat.mode & 0o077 ||
        stat.nlink !== 1
      )
        throw new ManagedLocalStateError("managed_private_file_invalid");
      const lock = new Database(path, { timeout: 0 });
      try {
        lock.exec("BEGIN IMMEDIATE");
      } catch (error) {
        lock.close();
        if (systemCode(error) === "SQLITE_BUSY")
          throw new ManagedLocalStateError(
            name.startsWith("workspace-") ? "managed_workspace_busy" : "managed_session_busy",
          );
        throw error;
      }
      let released = false;
      return () => {
        if (!released) {
          released = true;
          lock.close();
        }
      };
    });
  }

  private syncDirectory(): void {
    const fd = openSync(this.root, constants.O_RDONLY);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
