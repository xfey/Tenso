import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { SqliteDatabase } from "./sqlite.js";

export type StoreMigration = {
  version: string;
  filename: string;
  sql: string;
  checksum: string;
};

export type AppliedStoreMigration = {
  version: string;
  checksum: string;
  applied_at: string;
};

type SchemaMigrationRow = {
  version: string;
  checksum: string;
};

const MIGRATION_FILENAME_PATTERN = /^\d{4}_[a-z0-9_]+\.sql$/u;

export class StoreMigrationChecksumMismatchError extends Error {
  constructor(version: string) {
    super(`Migration ${version} checksum does not match recorded schema_migrations row`);
    this.name = "StoreMigrationChecksumMismatchError";
  }
}

export function createMigrationChecksum(sql: string): string {
  return `sha256:${createHash("sha256").update(sql, "utf8").digest("hex")}`;
}

export function migrationVersionFromFilename(filename: string): string {
  if (!MIGRATION_FILENAME_PATTERN.test(filename)) {
    throw new Error(`Invalid migration filename: ${filename}`);
  }

  return basename(filename, ".sql");
}

export function loadStoreMigrations(migrationsDirectory: string): StoreMigration[] {
  return readdirSync(migrationsDirectory)
    .filter((filename) => MIGRATION_FILENAME_PATTERN.test(filename))
    .sort()
    .map((filename) => {
      const sql = readFileSync(join(migrationsDirectory, filename), "utf8");

      return {
        version: migrationVersionFromFilename(filename),
        filename,
        sql,
        checksum: createMigrationChecksum(sql),
      };
    });
}

function ensureSchemaMigrationsTable(db: SqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

function readAppliedMigrationRows(db: SqliteDatabase): Map<string, SchemaMigrationRow> {
  const rows = db
    .prepare<[], SchemaMigrationRow>("SELECT version, checksum FROM schema_migrations")
    .all();

  return new Map(rows.map((row) => [row.version, row]));
}

export function applyStoreMigrations(
  db: SqliteDatabase,
  migrations: readonly StoreMigration[],
  now: () => Date = () => new Date(),
): AppliedStoreMigration[] {
  ensureSchemaMigrationsTable(db);

  const appliedRows = readAppliedMigrationRows(db);
  const appliedMigrations: AppliedStoreMigration[] = [];
  const insertMigration = db.prepare<[string, string, string]>(
    "INSERT INTO schema_migrations (version, checksum, applied_at) VALUES (?, ?, ?)",
  );
  const applyMigration = db.transaction((migration: StoreMigration, appliedAt: string) => {
    db.exec(migration.sql);
    insertMigration.run(migration.version, migration.checksum, appliedAt);
  });

  for (const migration of migrations) {
    const applied = appliedRows.get(migration.version);
    if (applied !== undefined) {
      if (applied.checksum !== migration.checksum) {
        throw new StoreMigrationChecksumMismatchError(migration.version);
      }

      continue;
    }

    const appliedAt = now().toISOString();
    applyMigration(migration, appliedAt);
    appliedMigrations.push({
      version: migration.version,
      checksum: migration.checksum,
      applied_at: appliedAt,
    });
  }

  return appliedMigrations;
}
