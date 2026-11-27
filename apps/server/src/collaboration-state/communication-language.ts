import type { SqliteDatabase } from "../store/index.js";
import {
  COMMUNICATION_LANGUAGE_POLICY_VERSION,
  isLanguagePreference,
  type LanguageDecision,
  type LanguagePreference,
} from "../communication-language/index.js";

export type LanguageOwner = { kind: "project" | "scratchpad" | "workflow" | "task"; ref: string };
export type StoredCommunicationLanguage = LanguagePreference & {
  basis: LanguageDecision["basis"];
  activity_ref: string | null;
  source_message_id: string | null;
  source_created_at: string | null;
};

export function readCommunicationLanguage(
  db: SqliteDatabase,
  owner: LanguageOwner = { kind: "project", ref: "current" },
): StoredCommunicationLanguage | null {
  const row = db
    .prepare<[string, string], StoredCommunicationLanguage>(
      `SELECT locale, preference, basis, activity_ref, source_message_id, source_created_at
     FROM communication_language_state WHERE owner_kind = ? AND owner_ref = ?`,
    )
    .get(owner.kind, owner.ref);
  if (row === undefined) return null;
  if (!isLanguagePreference(row)) throw new Error("communication_language_state_invalid");
  return row;
}

export function writeCommunicationLanguage(
  db: SqliteDatabase,
  input: {
    owner: LanguageOwner;
    language: LanguagePreference & { basis: LanguageDecision["basis"] };
    activityRef?: string;
    sourceCursor?: { message_id: string; created_at: string };
    now: () => Date;
  },
): void {
  if (!isLanguagePreference(input.language))
    throw new Error("communication_language_state_invalid");
  db.prepare(
    `INSERT INTO communication_language_state
      (owner_kind, owner_ref, locale, preference, basis, policy_version, activity_ref,
       source_message_id, source_created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_kind, owner_ref) DO UPDATE SET
       locale = excluded.locale, preference = excluded.preference, basis = excluded.basis,
       policy_version = excluded.policy_version, activity_ref = excluded.activity_ref,
       source_message_id = excluded.source_message_id, source_created_at = excluded.source_created_at,
       updated_at = excluded.updated_at
     WHERE excluded.owner_kind != 'project' OR
       communication_language_state.source_created_at IS NULL OR
       (excluded.source_created_at, excluded.source_message_id) >
       (communication_language_state.source_created_at, communication_language_state.source_message_id)`,
  ).run(
    input.owner.kind,
    input.owner.ref,
    input.language.locale,
    input.language.preference,
    input.language.basis,
    COMMUNICATION_LANGUAGE_POLICY_VERSION,
    input.activityRef ?? null,
    input.sourceCursor?.message_id ?? null,
    input.sourceCursor?.created_at ?? null,
    input.now().toISOString(),
  );
}

export function copyCommunicationLanguage(
  db: SqliteDatabase,
  input: {
    from: LanguageOwner;
    to: LanguageOwner;
    now: () => Date;
  },
): void {
  const language = readCommunicationLanguage(db, input.from);
  if (language === null) return;
  writeCommunicationLanguage(db, { owner: input.to, language, now: input.now });
}
