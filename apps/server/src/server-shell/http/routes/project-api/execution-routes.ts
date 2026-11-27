import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdempotencyKey } from "@tutti/shared/ids";

import {
  CursorPageRequestSchema,
  ExecutionStatusProjectionSchema,
  GetRecoverySummariesRequestSchema,
  GetRecoverySummariesResponseSchema,
  GetRecoverySummaryResponseSchema,
  TaskDetailProjectionSchema,
  TaskProjectionSchema,
  TaskRunResultsPageSchema,
  RetryTaskBodySchema,
  RetryTaskResponseSchema,
  type CommandEnvelope,
  type CursorPageRequest,
  type GetRecoverySummariesRequest,
  type RetryTaskDisposition,
  type RetryTaskPayload,
  type RetryTaskResponse,
} from "@tutti/shared/schemas/api";

import {
  createIdleExecutionStatusProjection,
  readRecoverySummariesPage,
  readRecoverySummaryProjection,
  readTaskDetailProjection,
  readTaskProjection,
  readTaskRunResultsPage,
} from "../../../../collaboration-state/index.js";
import { executeIdempotentCommand } from "../../../command-idempotency/index.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { HostProjectNotFoundError } from "./errors.js";
import {
  RecoverySummaryParamsSchema,
  TaskParamsSchema,
  type RecoverySummaryParams,
  type TaskParams,
} from "./schemas.js";
import {
  requireControlPlane,
  requireHostProjectSession,
  requireProjectStore,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";
import { taskRetryInvalidates } from "./invalidations.js";

export function registerExecutionRoutes(
  app: FastifyInstance,
  options: HostProjectApiRouteOptions,
): void {
  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/tasks/:taskId/detail`,
    {
      schema: {
        params: TaskParamsSchema,
        response: {
          200: TaskDetailProjectionSchema,
        },
      },
    },
    (request: FastifyRequest<{ Params: TaskParams }>) => {
      requireHostProjectSession(request, options);
      const projection = readTaskDetailProjection(
        requireProjectStore(options).db,
        request.params.taskId,
      );
      if (projection === null) {
        throw new HostProjectNotFoundError("Task was not found");
      }

      return projection;
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/tasks/:taskId/run-results`,
    {
      schema: {
        params: TaskParamsSchema,
        querystring: CursorPageRequestSchema,
        response: {
          200: TaskRunResultsPageSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Params: TaskParams;
        Querystring: CursorPageRequest;
      }>,
    ) => {
      requireHostProjectSession(request, options);
      const page = readTaskRunResultsPage(
        requireProjectStore(options).db,
        request.params.taskId,
        request.query,
      );
      if (page === null) {
        throw new HostProjectNotFoundError("Task was not found");
      }

      return page;
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/tasks/:taskId/retry`,
    {
      schema: {
        params: TaskParamsSchema,
        body: RetryTaskBodySchema,
        response: { 200: RetryTaskResponseSchema },
      },
    },
    (
      request: FastifyRequest<{
        Params: TaskParams;
        Body: CommandEnvelope<RetryTaskPayload>;
      }>,
    ): RetryTaskResponse => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const controlPlane = requireControlPlane(options);
      const execution = executeIdempotentCommand<RetryTaskDisposition, never>({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "task.retry",
        target_ref: request.body.payload.expected_latest_run_result_id,
        payload: {
          task_id: request.params.taskId,
          ...request.body.payload,
        },
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: () => controlPlane.retryTask(request.params.taskId, request.body.payload),
      });
      return {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates: taskRetryInvalidates(request.params.taskId),
      };
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/recovery-summaries`,
    {
      schema: {
        querystring: GetRecoverySummariesRequestSchema,
        response: {
          200: GetRecoverySummariesResponseSchema,
        },
      },
    },
    (request: FastifyRequest<{ Querystring: GetRecoverySummariesRequest }>) => {
      requireHostProjectSession(request, options);
      return readRecoverySummariesPage(requireProjectStore(options).db, request.query);
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/recovery-summaries/:recoveryId`,
    {
      schema: {
        params: RecoverySummaryParamsSchema,
        response: {
          200: GetRecoverySummaryResponseSchema,
        },
      },
    },
    (request: FastifyRequest<{ Params: RecoverySummaryParams }>) => {
      requireHostProjectSession(request, options);
      const recoverySummary = readRecoverySummaryProjection(
        requireProjectStore(options).db,
        request.params.recoveryId,
      );
      if (recoverySummary === null) {
        throw new HostProjectNotFoundError("Recovery summary was not found");
      }

      return { recovery_summary: recoverySummary };
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/tasks/:taskId`,
    {
      schema: {
        params: TaskParamsSchema,
        response: {
          200: TaskProjectionSchema,
        },
      },
    },
    (request: FastifyRequest<{ Params: TaskParams }>) => {
      requireHostProjectSession(request, options);
      const task = readTaskProjection(requireProjectStore(options).db, request.params.taskId);
      if (task === null) {
        throw new HostProjectNotFoundError("Task was not found");
      }

      return task;
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/execution-status`,
    {
      schema: {
        response: {
          200: ExecutionStatusProjectionSchema,
        },
      },
    },
    (request) => {
      requireHostProjectSession(request, options);
      return (
        options.controlPlane?.getExecutionStatus() ??
        createIdleExecutionStatusProjection(options.now)
      );
    },
  );
}
