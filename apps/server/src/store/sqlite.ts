import { createRequire } from "node:module";

import type {
  Database as BetterSqlite3Database,
  Options as BetterSqlite3Options,
} from "better-sqlite3";

type BetterSqlite3DatabaseConstructor = new (
  filename: string | Buffer,
  options?: BetterSqlite3Options,
) => BetterSqlite3Database;

const loadNativeModule = createRequire(import.meta.url);
const Database = loadNativeModule("better-sqlite3") as BetterSqlite3DatabaseConstructor;

export type SqliteDatabase = BetterSqlite3Database;
export type SqliteOpenOptions = BetterSqlite3Options;

export type OpenHostProjectDatabaseOptions = {
  databasePath: string;
  readonly?: boolean;
};

export function initializeSqliteConnection(db: SqliteDatabase): void {
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
}

export function openHostProjectDatabase(options: OpenHostProjectDatabaseOptions): SqliteDatabase {
  const openOptions: SqliteOpenOptions = {};
  if (options.readonly !== undefined) {
    openOptions.readonly = options.readonly;
  }

  const db = new Database(options.databasePath, openOptions);
  initializeSqliteConnection(db);

  return db;
}

export function withHostStoreTransaction<T>(
  db: SqliteDatabase,
  operation: (tx: SqliteDatabase) => T,
): T {
  return db.transaction(() => operation(db))();
}
