import type { TaskId } from "@tutti/shared/ids";
import type {
  TaskDetailProjection,
  TaskDetailResultProjection,
} from "@tutti/shared/schemas/api";

import type { SqliteDatabase } from "../store/index.js";

import type { TaskDetailRow } from "./storage-types.js";
import { parseJson, parseTaskContractJson } from "./serialization.js";
import { readTaskProjection } from "./worklist.js";

export function readTaskDetailProjection(
  db: SqliteDatabase,
  taskId: TaskId,
): TaskDetailProjection | null {
  const task = readTaskProjection(db, taskId);
  if (task === null) {
    return null;
  }

  const row = db
    .prepare<[TaskId], TaskDetailRow>("SELECT * FROM task_details WHERE task_id = ?")
    .get(taskId);
  if (row === undefined) {
    return null;
  }

  const detail: TaskDetailProjection["detail"] = {
    task_id: taskId,
    contract: parseTaskContractJson(row.contract_json),
    result: parseJson<TaskDetailResultProjection>(row.result_json, {}),
    updated_at: row.updated_at,
  };
  if (row.frozen_contract_since_activity_ref !== null) {
    detail.frozen_contract_since_activity_ref = row.frozen_contract_since_activity_ref;
  }

  return { task, detail };
}
