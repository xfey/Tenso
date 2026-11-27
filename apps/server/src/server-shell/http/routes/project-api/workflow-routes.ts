import type { FastifyInstance, FastifyRequest } from "fastify";
import { Value } from "@sinclair/typebox/value";
import { HostProjectBadRequestError } from "./errors.js";
import {
  readTaskCompileRequestStatus,
  readTaskCompileCommandRef,
} from "../../../../control-plane/task-compile-request-status.js";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  RunSchedulerNowBodySchema,
  CurrentWorklistSubmissionSchema,
  WorklistSubmissionQuerySchema,
  RunSchedulerNowResponseSchema,
  ScratchpadProjectionSchema,
  SubmitWorklistBodySchema,
  SubmitWorklistResponseSchema,
  WorklistProjectionSchema,
  type CommandEnvelope,
  type RunSchedulerNowDisposition,
  type RunSchedulerNowPayload,
  type RunSchedulerNowResponse,
  type SubmitWorklistDisposition,
  type SubmitWorklistPayload,
  type SubmitWorklistResponse,
  type SubmitWorklistResult,
} from "@tutti/shared/schemas/api";

import {
  readScratchpadProjection,
  readWorklistProjection,
} from "../../../../collaboration-state/index.js";
import { executeIdempotentCommand } from "../../../command-idempotency/index.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { schedulerRunNowInvalidates, worklistSubmitInvalidates } from "./invalidations.js";
import {
  requireControlPlane,
  requireHostProjectSession,
  requireProjectStore,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";

export function registerWorkflowRoutes(
  app: FastifyInstance,
  options: HostProjectApiRouteOptions,
): void {
  app.get<{ Querystring: { workflow_ref?: string; command_id?: string } }>(
    `${HOST_PROJECT_API_BASE_PATH}/worklist/submission`,
    {
      preValidation: (request, _reply, done) =>
        done(
          Value.Check(WorklistSubmissionQuerySchema, request.query)
            ? undefined
            : new HostProjectBadRequestError("Request status query is invalid"),
        ),
      schema: {
        querystring: WorklistSubmissionQuerySchema,
        response: { 200: CurrentWorklistSubmissionSchema },
      },
    },
    (
      request: FastifyRequest<{ Querystring: { workflow_ref?: string; command_id?: string } }>,
      reply,
    ) => {
      requireHostProjectSession(request, options);
      reply.header("cache-control", "no-store");
      const db = requireProjectStore(options).db;
      const ref =
        request.query.command_id === undefined
          ? request.query.workflow_ref
          : readTaskCompileCommandRef(db, request.query.command_id);
      return {
        request:
          request.query.command_id !== undefined && ref === undefined
            ? null
            : readTaskCompileRequestStatus(
                db,
                requireControlPlane(options).getExecutionStatus(),
                ref,
              ),
      };
    },
  );
  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/scratchpad`,
    {
      schema: {
        response: {
          200: ScratchpadProjectionSchema,
        },
      },
    },
    (request) => {
      requireHostProjectSession(request, options);
      return readScratchpadProjection(requireProjectStore(options).db);
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/worklist`,
    {
      schema: {
        response: {
          200: WorklistProjectionSchema,
        },
      },
    },
    (request) => {
      requireHostProjectSession(request, options);
      return readWorklistProjection(requireProjectStore(options).db);
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/worklist/submit`,
    {
      schema: {
        body: SubmitWorklistBodySchema,
        response: {
          200: SubmitWorklistResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<SubmitWorklistPayload>;
      }>,
    ): SubmitWorklistResponse => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const controlPlane = requireControlPlane(options);
      const execution = executeIdempotentCommand<SubmitWorklistDisposition, SubmitWorklistResult>({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "worklist.submit",
        target_ref: "scratchpad:current",
        payload: request.body.payload,
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: (tx) => {
          const result = controlPlane.startTaskCompile(request.body.payload);
          const ref = result.result?.submission_ref;
          if (ref !== undefined) {
            tx.prepare(
              "INSERT INTO task_compile_request_commands (command_id, workflow_ref) VALUES (?, ?)",
            ).run(request.body.command_id, ref);
          }
          return result;
        },
      });
      const response: SubmitWorklistResponse = {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates: worklistSubmitInvalidates(),
      };
      if (execution.result !== undefined) {
        response.result = execution.result;
      } else if (execution.replayed) {
        const ref = readTaskCompileCommandRef(store.db, request.body.command_id);
        if (ref !== undefined) response.result = { submission_ref: ref };
      }

      return response;
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/scheduler/run-now`,
    {
      schema: {
        body: RunSchedulerNowBodySchema,
        response: {
          200: RunSchedulerNowResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<RunSchedulerNowPayload>;
      }>,
    ): RunSchedulerNowResponse => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const controlPlane = requireControlPlane(options);
      const execution = executeIdempotentCommand<RunSchedulerNowDisposition, never>({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "scheduler.run_now",
        target_ref: "worklist",
        payload: request.body.payload,
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: () => controlPlane.runSchedulerNow(request.body.payload),
      });

      return {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates: schedulerRunNowInvalidates(execution.disposition),
      };
    },
  );
}
