import {
  createTaskId,
  createTaskModuleId,
  type ActivityRef,
  type TaskId,
  type TaskModuleId,
  type WorkflowInvocationRef,
} from "@tutti/shared/ids";
import type {
  TaskModuleProjection,
  TaskProjection,
  WorklistCompiledTaskSummary,
  WorklistProjection,
} from "@tutti/shared/schemas/api";

import type { SqliteDatabase } from "../store/index.js";

import type {
  ApplyTaskCompileProposalResult,
  MarkTaskRunStartedInput,
  MarkTaskRunStartedResult,
  NextRunnableTaskResult,
  RecoverableScheduledRun,
  TaskCompileProposalInput,
} from "./types.js";
import type { TaskModuleRow, TaskRow } from "./storage-types.js";
import { nowIso, stringifyJson } from "./serialization.js";
import { recordReadNotificationEvent } from "./read-state.js";

function mapTaskModuleRow(row: TaskModuleRow): TaskModuleProjection {
  const module: TaskModuleProjection = {
    id: row.id,
    name: row.name,
    order: row.sort_order,
    archived: row.archived === 1,
    created_at: row.created_at,
  };
  if (row.summary !== null) {
    module.summary = row.summary;
  }
  if (row.updated_at !== null) {
    module.updated_at = row.updated_at;
  }

  return module;
}

function mapTaskRow(row: TaskRow): TaskProjection {
  const task: TaskProjection = {
    id: row.id,
    module_id: row.module_id,
    title: row.title,
    summary: row.summary,
    status: row.status,
    order: row.sort_order,
    created_from_workflow_ref: row.created_from_workflow_ref,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.current_activity_ref !== null) {
    task.current_activity_ref = row.current_activity_ref;
  }
  if (row.active_clarification_thread_id !== null) {
    task.active_clarification_thread_ref = row.active_clarification_thread_id;
  }
  if (row.latest_run_result_id !== null) {
    task.latest_run_result_id = row.latest_run_result_id;
  }

  return task;
}

export function readTaskProjection(db: SqliteDatabase, taskId: TaskId): TaskProjection | null {
  const row = db.prepare<[TaskId], TaskRow>("SELECT * FROM tasks WHERE id = ?").get(taskId);

  return row === undefined ? null : mapTaskRow(row);
}

export function readTaskProjectionByActivityRef(
  db: SqliteDatabase,
  activityRef: ActivityRef,
): TaskProjection | null {
  const row = db
    .prepare<[ActivityRef], TaskRow>("SELECT * FROM tasks WHERE current_activity_ref = ? LIMIT 1")
    .get(activityRef);

  return row === undefined ? null : mapTaskRow(row);
}

export function readCompiledTaskSummariesByWorkflowRef(
  db: SqliteDatabase,
  workflowRef: WorkflowInvocationRef,
): WorklistCompiledTaskSummary[] {
  const rows = db
    .prepare<[WorkflowInvocationRef], TaskRow & { module_name: string }>(
      `
        SELECT
          tasks.*,
          task_modules.name AS module_name
        FROM tasks
        JOIN task_modules ON task_modules.id = tasks.module_id
        WHERE tasks.created_from_workflow_ref = ?
        ORDER BY task_modules.sort_order ASC,
                 task_modules.id ASC,
                 tasks.sort_order ASC,
                 tasks.id ASC
      `,
    )
    .all(workflowRef);

  return rows.map((row) => ({
    task_id: row.id as TaskId,
    title: row.title,
    summary: row.summary,
    status: row.status,
    module_id: row.module_id as TaskModuleId,
    module_name: row.module_name,
  }));
}

export function readWorklistProjection(db: SqliteDatabase): WorklistProjection {
  const moduleRows = db
    .prepare<[], TaskModuleRow>(
      `
        SELECT *
        FROM task_modules
        ORDER BY sort_order ASC, id ASC
      `,
    )
    .all();
  const taskRows = db
    .prepare<[], TaskRow>(
      `
        SELECT *
        FROM tasks
        ORDER BY module_id ASC, sort_order ASC, id ASC
      `,
    )
    .all();
  const tasksByModule = new Map<string, TaskProjection[]>();
  for (const row of taskRows) {
    const tasks = tasksByModule.get(row.module_id) ?? [];
    tasks.push(mapTaskRow(row));
    tasksByModule.set(row.module_id, tasks);
  }

  const modules = moduleRows.map((row) => ({
    module: mapTaskModuleRow(row),
    tasks: tasksByModule.get(row.id) ?? [],
  }));
  const latestUpdatedAt = [
    ...moduleRows.map((row) => row.updated_at),
    ...taskRows.map((row) => row.updated_at),
  ]
    .filter((value): value is string => value !== null)
    .sort()
    .at(-1);

  const projection: WorklistProjection = { modules };
  if (latestUpdatedAt !== undefined) {
    projection.updated_at = latestUpdatedAt;
  }

  return projection;
}

export function readNextRunnableTask(db: SqliteDatabase): NextRunnableTaskResult {
  const rows = db
    .prepare<[], TaskRow>(
      `
        SELECT tasks.*
        FROM tasks
        JOIN task_modules ON task_modules.id = tasks.module_id
        WHERE tasks.status = 'todo'
          AND task_modules.archived = 0
        ORDER BY task_modules.sort_order ASC,
                 task_modules.id ASC,
                 tasks.sort_order ASC,
                 tasks.id ASC
      `,
    )
    .all();
  const first = rows[0];
  if (first === undefined) {
    return { kind: "none" };
  }

  return {
    kind: "found",
    task: mapTaskRow(first),
    queued_task_ids: rows.map((row) => row.id as TaskId),
  };
}

export function readRecoverableScheduledRun(db: SqliteDatabase): RecoverableScheduledRun | null {
  const runningRows = db
    .prepare<[], TaskRow>(
      `
        SELECT tasks.*
        FROM tasks
        JOIN task_modules ON task_modules.id = tasks.module_id
        WHERE tasks.status = 'running'
          AND tasks.current_activity_ref IS NOT NULL
        ORDER BY task_modules.sort_order ASC,
                 task_modules.id ASC,
                 tasks.sort_order ASC,
                 tasks.id ASC
      `,
    )
    .all();
  if (runningRows.length !== 1) {
    return null;
  }

  const running = runningRows[0];
  if (running === undefined || running.current_activity_ref === null) {
    return null;
  }

  const todoRows = db
    .prepare<[], TaskRow>(
      `
        SELECT tasks.*
        FROM tasks
        JOIN task_modules ON task_modules.id = tasks.module_id
        WHERE tasks.status = 'todo'
          AND task_modules.archived = 0
        ORDER BY task_modules.sort_order ASC,
                 task_modules.id ASC,
                 tasks.sort_order ASC,
                 tasks.id ASC
      `,
    )
    .all();

  return {
    task: mapTaskRow(running),
    activity_ref: running.current_activity_ref as ActivityRef,
    queued_task_ids: [running.id as TaskId, ...todoRows.map((row) => row.id as TaskId)],
  };
}

export function markTaskRunStarted(
  db: SqliteDatabase,
  input: MarkTaskRunStartedInput,
): MarkTaskRunStartedResult {
  const row = db.prepare<[TaskId], TaskRow>("SELECT * FROM tasks WHERE id = ?").get(input.task_id);
  if (row === undefined) {
    return { kind: "not_found" };
  }
  if (row.status !== "todo") {
    return {
      kind: "not_runnable",
      task: mapTaskRow(row),
    };
  }

  const updatedAt = nowIso(input.now);
  db.prepare<[ActivityRef, string, TaskId], never>(
    `
      UPDATE tasks
      SET status = 'running',
          current_activity_ref = ?,
          updated_at = ?
      WHERE id = ?
        AND status = 'todo'
    `,
  ).run(input.activity_ref, updatedAt, input.task_id);
  recordReadNotificationEvent(db, {
    scope: "worklist",
    source_kind: "task_run_started",
    source_ref: input.task_id,
    occurred_at: updatedAt,
  });

  const task = readTaskProjection(db, input.task_id);
  if (task === null) {
    return { kind: "not_found" };
  }

  return {
    kind: "started",
    task,
  };
}

function readMaxModuleSortOrder(db: SqliteDatabase): number {
  const row = db
    .prepare<[], { max_order: number | null }>(
      `
        SELECT MAX(sort_order) AS max_order
        FROM task_modules
      `,
    )
    .get();

  return row?.max_order ?? 0;
}

function readMaxTaskSortOrder(db: SqliteDatabase, moduleId: TaskModuleId): number {
  const row = db
    .prepare<[TaskModuleId], { max_order: number | null }>(
      `
        SELECT MAX(sort_order) AS max_order
        FROM tasks
        WHERE module_id = ?
      `,
    )
    .get(moduleId);

  return row?.max_order ?? 0;
}

export function applyTaskCompileProposal(
  db: SqliteDatabase,
  input: TaskCompileProposalInput,
): ApplyTaskCompileProposalResult {
  const createdAt = nowIso(input.now);
  const changedModuleIds: TaskModuleId[] = [];
  const changedTaskIds: TaskId[] = [];
  const insert = db.transaction(() => {
    const baseModuleOrder = readMaxModuleSortOrder(db);
    const moduleIdByTempKey = new Map<string, TaskModuleId>();
    const nextTaskOrderByModule = new Map<TaskModuleId, number>();

    input.proposal.modules.forEach((moduleInput, moduleIndex) => {
      if (moduleIdByTempKey.has(moduleInput.temp_key)) {
        throw new Error(`Duplicate task_compile module temp_key: ${moduleInput.temp_key}`);
      }
      const moduleId = createTaskModuleId();
      const moduleOrder = baseModuleOrder + (moduleIndex + 1) * 10;
      db.prepare<[TaskModuleId, string, string | null, number, string, string], never>(
        `
          INSERT INTO task_modules (
            id,
            name,
            summary,
            sort_order,
            archived,
            created_at,
            updated_at
          )
          VALUES (?, ?, ?, ?, 0, ?, ?)
        `,
      ).run(moduleId, moduleInput.name, null, moduleOrder, createdAt, createdAt);
      changedModuleIds.push(moduleId);
      moduleIdByTempKey.set(moduleInput.temp_key, moduleId);
      nextTaskOrderByModule.set(moduleId, 0);
    });

    input.proposal.tasks.forEach((taskInput) => {
      const moduleId =
        taskInput.existing_module_key ??
        (taskInput.module_temp_key === undefined
          ? undefined
          : moduleIdByTempKey.get(taskInput.module_temp_key));
      if (moduleId === undefined) {
        throw new Error(`Task ${taskInput.title} does not reference a module`);
      }

      const currentOrder =
        nextTaskOrderByModule.get(moduleId) ?? readMaxTaskSortOrder(db, moduleId);
      const taskOrder = currentOrder + 10;
      nextTaskOrderByModule.set(moduleId, taskOrder);

      const taskId = createTaskId();
      db.prepare<
        [TaskId, TaskModuleId, string, string, number, WorkflowInvocationRef, string, string],
        never
      >(
        `
          INSERT INTO tasks (
            id,
            module_id,
            title,
            summary,
            status,
            sort_order,
            created_from_workflow_ref,
            created_at,
            updated_at
          )
          VALUES (?, ?, ?, ?, 'todo', ?, ?, ?, ?)
        `,
      ).run(
        taskId,
        moduleId,
        taskInput.title,
        taskInput.summary,
        taskOrder,
        input.workflow_ref,
        createdAt,
        createdAt,
      );
      db.prepare<[TaskId, string, string], never>(
        `
          INSERT INTO task_details (
            task_id,
            contract_json,
            result_json,
            updated_at
          )
          VALUES (?, ?, '{}', ?)
        `,
      ).run(taskId, stringifyJson(taskInput.contract), createdAt);
      changedTaskIds.push(taskId);
    });
  });

  insert();
  if (changedModuleIds.length > 0 || changedTaskIds.length > 0) {
    recordReadNotificationEvent(db, {
      scope: "worklist",
      source_kind: "task_compile",
      source_ref: input.workflow_ref,
      occurred_at: createdAt,
    });
  }

  return {
    worklist: readWorklistProjection(db),
    changed_module_ids: changedModuleIds,
    changed_task_ids: changedTaskIds,
  };
}
