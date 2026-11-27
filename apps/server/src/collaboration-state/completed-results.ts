import type { SqliteDatabase } from "../store/index.js";

type CompletedResultRecord = {
  id: string;
  task_id: string;
  title: string;
  created_at: string;
  result_json: string;
};
/** Read persisted completion evidence; never infer it from a task's current status. */
export function readCompletedResultRecord(
  db: SqliteDatabase,
  resultId?: string,
): CompletedResultRecord | null {
  return (
    db
      .prepare<[string | null, string | null], CompletedResultRecord>(
        `
    SELECT r.id, r.task_id, t.title, r.created_at, r.result_json
    FROM run_results r JOIN tasks t ON t.id = r.task_id
    WHERE r.result_kind = 'finished'
      AND json_extract(r.result_json, '$.outcome') = 'completed'
      AND (? IS NULL OR r.id = ?)
    ORDER BY r.created_at DESC, r.id DESC LIMIT 1
  `,
      )
      .get(resultId ?? null, resultId ?? null) ?? null
  );
}
