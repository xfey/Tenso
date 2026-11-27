import type { ProjectId } from "@tutti/shared/ids";

import type { SqliteDatabase } from "./sqlite.js";

export type HostStoreMetadata = {
  project_id: ProjectId;
  schema_version: number;
  created_at: string;
  updated_at: string;
};

export type InitializeHostStoreMetadataOptions = {
  projectId: ProjectId;
  schemaVersion?: number;
  now?: () => Date;
};

type StoreMetadataRow = {
  project_id: ProjectId;
  schema_version: number;
  created_at: string;
  updated_at: string;
};

export class HostStoreMetadataMismatchError extends Error {
  constructor(expectedProjectId: ProjectId, actualProjectId: string) {
    super(
      `Host store metadata project_id mismatch: expected ${expectedProjectId}, got ${actualProjectId}`,
    );
    this.name = "HostStoreMetadataMismatchError";
  }
}

export function initializeHostStoreMetadata(
  db: SqliteDatabase,
  options: InitializeHostStoreMetadataOptions,
): HostStoreMetadata {
  const schemaVersion = options.schemaVersion ?? 1;
  const now = (options.now ?? (() => new Date()))().toISOString();
  const existing = db
    .prepare<
      [],
      StoreMetadataRow
    >("SELECT project_id, schema_version, created_at, updated_at FROM store_metadata WHERE id = 'current'")
    .get();

  if (existing !== undefined) {
    if (existing.project_id !== options.projectId) {
      throw new HostStoreMetadataMismatchError(options.projectId, existing.project_id);
    }

    return existing;
  }

  db.prepare<[ProjectId, number, string, string]>(
    `
      INSERT INTO store_metadata (id, project_id, schema_version, created_at, updated_at)
      VALUES ('current', ?, ?, ?, ?)
    `,
  ).run(options.projectId, schemaVersion, now, now);

  return {
    project_id: options.projectId,
    schema_version: schemaVersion,
    created_at: now,
    updated_at: now,
  };
}
