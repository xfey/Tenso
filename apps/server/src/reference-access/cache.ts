import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  assertReferenceCacheIsolation,
  initializeReferenceCacheDirectory,
  REFERENCE_CACHE_PATH,
} from "../workspace-ops/reference-cache-policy.js";

const MAX_BYTES = 10 * 1024 * 1024;
const SAFE_REF = /^[A-Za-z0-9_-]{1,128}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const MAX_PIN_MS = 24 * 60 * 60 * 1000;

export class ReferenceCacheError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ReferenceCacheError";
  }
}

export type ReferenceCopy = {
  source_ref: string;
  revision: string;
  sha256: string;
  path: string;
  size_bytes: number;
  media_type: string;
  checked_at: string;
};
type Entry = ReferenceCopy & { last_used_at: number };
type Pin = { key: string; expires_at: number; copy: ReferenceCopy };
type Ledger = {
  version: 1;
  workspace: string;
  entries: Record<string, Entry>;
  pins: Record<string, Pin>;
};
export type ReferenceFetchResult = {
  revision: string;
  media_type: string;
  content: Uint8Array;
};

function fail(): never {
  throw new ReferenceCacheError("reference_cache_invalid");
}
function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
function regular(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return false;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail();
  return true;
}
function ensureDirectories(path: string): void {
  const absolute = resolve(path);
  const parent = dirname(absolute);
  if (parent !== absolute) ensureDirectories(parent);
  const stat = lstatSync(absolute, { throwIfNoEntry: false });
  if (stat !== undefined) {
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail();
  } else mkdirSync(absolute, { mode: 0o700 });
}
function relativeCopyPath(source: string, digest: string): string {
  return `${REFERENCE_CACHE_PATH}/${source}/${digest}.bin`;
}

export class ExternalReferenceCache {
  private readonly workspace: string;
  private readonly ledgerFile: string;
  private readonly ledger: Ledger;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly options: {
      workspaceRoot: string;
      ledgerRoot: string;
      now?: () => number;
      maxTotalBytes?: number;
      retentionMs?: number;
    },
  ) {
    this.workspace = realpathSync(options.workspaceRoot);
    if (
      (options.maxTotalBytes !== undefined &&
        (!Number.isSafeInteger(options.maxTotalBytes) || options.maxTotalBytes < 1)) ||
      (options.retentionMs !== undefined &&
        (!Number.isSafeInteger(options.retentionMs) || options.retentionMs < 0))
    )
      fail();
    const ledgerRoot = resolve(options.ledgerRoot);
    if (ledgerRoot === this.workspace || ledgerRoot.startsWith(`${this.workspace}/`)) fail();
    ensureDirectories(ledgerRoot);
    this.ledgerFile = join(ledgerRoot, "cache.json");
    if (regular(this.ledgerFile)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(this.ledgerFile, "utf8"));
        this.ledger = this.validateLedger(parsed);
      } catch {
        fail();
      }
    } else {
      this.ledger = { version: 1, workspace: this.workspace, entries: {}, pins: {} };
    }
    initializeReferenceCacheDirectory(this.workspace);
    this.save();
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private validateLedger(value: unknown): Ledger {
    if (value === null || typeof value !== "object") fail();
    const candidate = value as Ledger;
    if (
      candidate.version !== 1 ||
      candidate.workspace !== this.workspace ||
      !candidate.entries ||
      !candidate.pins ||
      typeof candidate.entries !== "object" ||
      typeof candidate.pins !== "object" ||
      Array.isArray(candidate.entries) ||
      Array.isArray(candidate.pins)
    )
      fail();
    for (const [key, entry] of Object.entries(candidate.entries)) {
      if (
        !entry ||
        !SAFE_REF.test(entry.source_ref) ||
        !DIGEST.test(entry.sha256) ||
        key !== `${entry.source_ref}:${entry.sha256}` ||
        entry.path !== relativeCopyPath(entry.source_ref, entry.sha256) ||
        typeof entry.revision !== "string" ||
        entry.revision.length > 256 ||
        typeof entry.media_type !== "string" ||
        entry.media_type.length > 128 ||
        !Number.isSafeInteger(entry.size_bytes) ||
        entry.size_bytes < 0 ||
        entry.size_bytes > MAX_BYTES ||
        !Number.isFinite(entry.last_used_at) ||
        !Number.isFinite(Date.parse(entry.checked_at))
      )
        fail();
    }
    for (const [key, pin] of Object.entries(candidate.pins)) {
      if (
        !/^[a-f0-9]{64}$/u.test(key) ||
        !pin ||
        !Number.isFinite(pin.expires_at) ||
        !Object.hasOwn(candidate.entries, pin.key) ||
        !pin.copy ||
        pin.copy.path !== candidate.entries[pin.key]?.path ||
        pin.copy.sha256 !== candidate.entries[pin.key]?.sha256 ||
        pin.copy.source_ref !== candidate.entries[pin.key]?.source_ref ||
        pin.copy.size_bytes !== candidate.entries[pin.key]?.size_bytes ||
        typeof pin.copy.media_type !== "string" ||
        pin.copy.media_type.length > 128 ||
        typeof pin.copy.revision !== "string" ||
        !pin.copy.revision ||
        pin.copy.revision.length > 256 ||
        !Number.isFinite(Date.parse(pin.copy.checked_at))
      )
        fail();
    }
    return candidate;
  }

  private save(): void {
    regular(this.ledgerFile);
    const temporary = `${this.ledgerFile}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.ledger), { flag: "wx", mode: 0o600 });
    renameSync(temporary, this.ledgerFile);
  }

  private bytes(entry: ReferenceCopy): Buffer {
    assertReferenceCacheIsolation(this.workspace, true);
    const directory = join(this.workspace, REFERENCE_CACHE_PATH, entry.source_ref);
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) fail();
    const path = join(this.workspace, entry.path);
    if (!regular(path)) throw new ReferenceCacheError("reference_cache_missing");
    if (lstatSync(path).size !== entry.size_bytes) fail();
    const content = readFileSync(path);
    if (hash(content) !== entry.sha256) fail();
    return content;
  }

  /** A pin belongs to a server-issued invocation, never to model-supplied identity. */
  async acquire(input: {
    sourceRef: string;
    invocationRef: string;
    expiresAt: number;
    fetch: () => Promise<ReferenceFetchResult>;
  }): Promise<{ copy: ReferenceCopy; cache_hit: boolean; content: Buffer }> {
    if (
      !SAFE_REF.test(input.sourceRef) ||
      !SAFE_REF.test(input.invocationRef) ||
      !Number.isFinite(input.expiresAt) ||
      input.expiresAt <= this.now() ||
      input.expiresAt > this.now() + MAX_PIN_MS
    )
      fail();
    const operation = this.tail.then(async () => {
      if (input.expiresAt <= this.now())
        throw new ReferenceCacheError("reference_invocation_expired");
      assertReferenceCacheIsolation(this.workspace, true);
      const pinKey = hash(Buffer.from(`${input.invocationRef}\0${input.sourceRef}`));
      const pin = this.ledger.pins[pinKey];
      if (pin !== undefined && pin.expires_at > this.now()) {
        const entry = this.ledger.entries[pin.key];
        if (entry === undefined) fail();
        const content = this.bytes(entry);
        entry.last_used_at = this.now();
        this.save();
        return { copy: pin.copy, cache_hit: true, content };
      }
      // A new invocation checks access and content. Failures never silently use stale bytes.
      const fetched = await input.fetch();
      assertReferenceCacheIsolation(this.workspace, true);
      if (input.expiresAt <= this.now())
        throw new ReferenceCacheError("reference_invocation_expired");
      if (
        fetched.content.byteLength > MAX_BYTES ||
        !fetched.revision ||
        fetched.revision.length > 256 ||
        !fetched.media_type ||
        fetched.media_type.length > 128
      )
        fail();
      const content = Buffer.from(fetched.content);
      const digest = hash(content);
      const key = `${input.sourceRef}:${digest}`;
      const existing = this.ledger.entries[key];
      this.prune(content.byteLength, key);
      const entry: Entry = {
        source_ref: input.sourceRef,
        revision: fetched.revision,
        sha256: digest,
        path: relativeCopyPath(input.sourceRef, digest),
        size_bytes: content.byteLength,
        media_type: fetched.media_type,
        checked_at: new Date(this.now()).toISOString(),
        last_used_at: this.now(),
      };
      ensureDirectories(join(this.workspace, REFERENCE_CACHE_PATH, input.sourceRef));
      const path = join(this.workspace, entry.path);
      if (existing !== undefined && regular(path)) this.bytes(existing);
      else if (regular(path)) {
        // Response-loss/crash orphan: adopt only an exact content-addressed regular file.
        if (!readFileSync(path).equals(content)) fail();
      } else {
        const temporary = `${path}.${randomUUID()}.tmp`;
        writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
        renameSync(temporary, path);
      }
      // Each version records its own observation. Pins capture revision independently below.
      this.ledger.entries[key] = entry;
      this.ledger.pins[pinKey] = { key, expires_at: input.expiresAt, copy: this.projection(entry) };
      this.save();
      return { copy: this.projection(entry), cache_hit: existing !== undefined, content };
    });
    this.tail = operation.catch(() => undefined);
    return operation;
  }

  private projection(entry: Entry): ReferenceCopy {
    return {
      source_ref: entry.source_ref,
      revision: entry.revision,
      sha256: entry.sha256,
      path: entry.path,
      size_bytes: entry.size_bytes,
      media_type: entry.media_type,
      checked_at: entry.checked_at,
    };
  }

  private prune(incomingBytes: number, incomingKey: string): void {
    const now = this.now();
    for (const [key, pin] of Object.entries(this.ledger.pins)) {
      if (pin.expires_at <= now) delete this.ledger.pins[key];
    }
    const protectedKeys = new Set(Object.values(this.ledger.pins).map((pin) => pin.key));
    const entries = Object.entries(this.ledger.entries).sort(
      (a, b) => a[1].last_used_at - b[1].last_used_at,
    );
    let total = entries.reduce((sum, [, entry]) => sum + entry.size_bytes, 0);
    const additional = Object.hasOwn(this.ledger.entries, incomingKey) ? 0 : incomingBytes;
    const maximum = this.options.maxTotalBytes ?? 100 * 1024 * 1024;
    const retention = this.options.retentionMs ?? 7 * 24 * 60 * 60 * 1000;
    for (const [key, entry] of entries) {
      if (key === incomingKey || protectedKeys.has(key)) continue;
      if (total + additional <= maximum && entry.last_used_at + retention > now) continue;
      if (regular(join(this.workspace, entry.path))) {
        this.bytes(entry); // Reject replacement/symlink/tampering before removal.
        unlinkSync(join(this.workspace, entry.path));
      }
      delete this.ledger.entries[key];
      total -= entry.size_bytes;
    }
    this.save();
    if (total + additional > maximum) throw new ReferenceCacheError("reference_cache_capacity");
  }
}
