import type { SqliteDatabase } from "../store/index.js";
import type { ReferenceCopy } from "./cache.js";
import type { ReferenceInvocation } from "./service.js";
import type { ReferenceAuthorization } from "@tutti/shared/schemas/api";

export function recordExternalReferenceAccessRequirement(
  db: SqliteDatabase,
  invocation: ReferenceInvocation,
  requestRef: string,
  authorization: ReferenceAuthorization,
  now: () => Date = () => new Date(),
): void {
  db.prepare(
    `INSERT OR IGNORE INTO external_reference_access_requirements
    (invocation_ref, request_ref, activity_ref, authorization_ref, profile, observed_at)
    VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    invocation.reference_invocation_ref,
    requestRef,
    invocation.activity_ref ?? null,
    authorization.authorization_ref,
    authorization.profile,
    now().toISOString(),
  );
}

/** Prior answer context only: a source reference is not proof of freshness in a later turn. */
export function readExternalReferenceReadSources(
  db: SqliteDatabase,
  invocationRef: string,
): string[] {
  return db
    .prepare<[string], { source_ref: string }>(
      `SELECT source_ref FROM external_reference_reads
       WHERE invocation_ref = ? ORDER BY checked_at, source_ref LIMIT 16`,
    )
    .all(invocationRef)
    .map((row) => row.source_ref);
}

/** Durable observation, separate from evictable cache metadata; no content or locator. */
export function recordExternalReferenceRead(
  db: SqliteDatabase,
  invocation: ReferenceInvocation,
  copy: ReferenceCopy,
): void {
  const invocationRef = invocation.reference_invocation_ref;
  const existing = db
    .prepare<[string, string], { revision: string; content_sha256: string }>(
      `
    SELECT revision, content_sha256 FROM external_reference_reads WHERE invocation_ref = ? AND source_ref = ?`,
    )
    .get(invocationRef, copy.source_ref);
  if (
    existing &&
    (existing.revision !== copy.revision || existing.content_sha256 !== copy.sha256)
  ) {
    throw new Error("reference_read_evidence_conflict");
  }
  db.prepare(
    `INSERT OR IGNORE INTO external_reference_reads
    (invocation_ref, activity_ref, source_ref, revision, content_sha256, size_bytes, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    invocationRef,
    invocation.activity_ref ?? null,
    copy.source_ref,
    copy.revision,
    copy.sha256,
    copy.size_bytes,
    copy.checked_at,
  );
}
