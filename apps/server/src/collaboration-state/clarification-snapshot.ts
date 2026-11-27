import type { ClarificationRoundRef } from "@tutti/shared/ids";
import type { SqliteDatabase } from "../store/index.js";
import type { MessageRow } from "./storage-types.js";
import { mapMessageRow } from "./messages.js";

/** Round messages are append-only; the eligible answer count is a stable CAS revision. */
export function readClarificationAnswerRevision(
  db: SqliteDatabase,
  roundId: ClarificationRoundRef,
) {
  return db
    .prepare<[ClarificationRoundRef], { count: number }>(
      `
    SELECT COUNT(*) AS count FROM messages
    WHERE scope_kind = 'clarification_round' AND clarification_round_id = ?
      AND message_kind = 'user_text'
      AND (author_kind = 'human' OR
        (author_kind = 'system' AND json_extract(refs_json, '$.development_operator') = 1))
  `,
    )
    .get(roundId)!.count;
}

/** Read the immutable submitted refs, not a first page or messages appended after sealing. */
export function readSubmittedClarificationMessages(
  db: SqliteDatabase,
  roundId: ClarificationRoundRef,
) {
  return db
    .prepare<[ClarificationRoundRef], MessageRow>(
      `
    SELECT messages.* FROM clarification_rounds AS rounds
    JOIN json_each(rounds.submitted_message_refs_json) AS submitted
    JOIN messages ON messages.id = submitted.value
    WHERE rounds.id = ? AND rounds.status = 'sealed'
      AND messages.scope_kind = 'clarification_round'
      AND messages.clarification_round_id = rounds.id
    ORDER BY CAST(submitted.key AS INTEGER)
  `,
    )
    .all(roundId)
    .map((row) => mapMessageRow(row));
}
