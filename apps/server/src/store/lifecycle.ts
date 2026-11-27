import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import type { ProjectId } from "@tutti/shared/ids";

import {
  recoverInProgressCommandIdempotencyRecords,
  type CommandRecoveryResolver,
  type CommandRecoveryScanResult,
} from "./command-recovery.js";
import { initializeHostStoreMetadata, type HostStoreMetadata } from "./metadata.js";
import {
  applyStoreMigrations,
  loadStoreMigrations,
  type AppliedStoreMigration,
} from "./migrations.js";
import { openHostProjectDatabase, type SqliteDatabase } from "./sqlite.js";

const defaultMigrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

export type HostProjectStore = {
  db: SqliteDatabase;
  database_path: string;
  metadata: HostStoreMetadata;
  applied_migrations: AppliedStoreMigration[];
  command_recovery: CommandRecoveryScanResult;
  interrupted_command_count: number;
  close: () => void;
};

export type OpenHostProjectStoreOptions = {
  localStoreRoot: string;
  projectId: ProjectId;
  migrationsDirectory?: string;
  commandRecoveryResolver?: CommandRecoveryResolver;
  deferCommandRecovery?: boolean;
  now?: () => Date;
};

function ensureLocalStoreRoot(localStoreRoot: string): void {
  mkdirSync(localStoreRoot, { recursive: true, mode: 0o700 });
}

export function openHostProjectStore(options: OpenHostProjectStoreOptions): HostProjectStore {
  const now = options.now ?? (() => new Date());
  const migrationsDirectory = options.migrationsDirectory ?? defaultMigrationsDirectory;
  ensureLocalStoreRoot(options.localStoreRoot);

  const databasePath = join(options.localStoreRoot, "tutti.sqlite");
  const db = openHostProjectDatabase({ databasePath });
  let opened = true;

  try {
    const appliedMigrations = applyStoreMigrations(
      db,
      loadStoreMigrations(migrationsDirectory),
      now,
    );
    const metadata = initializeHostStoreMetadata(db, {
      projectId: options.projectId,
      now,
    });
    const commandRecovery = options.deferCommandRecovery
      ? { total_count: 0, completed_count: 0, failed_count: 0, interrupted_count: 0 }
      : recoverInProgressCommandIdempotencyRecords(db, {
          ...(options.commandRecoveryResolver === undefined
            ? {}
            : { resolve: options.commandRecoveryResolver }),
          now,
        });

    return {
      db,
      database_path: databasePath,
      metadata,
      applied_migrations: appliedMigrations,
      command_recovery: commandRecovery,
      interrupted_command_count: commandRecovery.interrupted_count,
      close: () => {
        if (!opened) {
          return;
        }

        opened = false;
        db.close();
      },
    };
  } catch (error) {
    db.close();
    opened = false;
    throw error;
  }
}
