import type { FastifyInstance, FastifyRequest } from "fastify";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  MarkReadBodySchema,
  MarkReadResponseSchema,
  ReadStateSummaryProjectionSchema,
  type CommandEnvelope,
  type MarkReadDisposition,
  type MarkReadPayload,
  type MarkReadResponse,
  type MarkReadResult,
  type QueryInvalidateEventPayload,
} from "@tutti/shared/schemas/api";

import {
  markReadStateScope,
  readReadStateSummary,
} from "../../../../collaboration-state/index.js";
import { executeIdempotentCommand } from "../../../command-idempotency/index.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { readStateInvalidates } from "./invalidations.js";
import {
  requireHostProjectSession,
  requireProjectStore,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";

export function registerReadStateRoutes(
  app: FastifyInstance,
  {
    options,
    workspaceEvents,
  }: {
    options: HostProjectApiRouteOptions;
    workspaceEvents: WorkspaceEventBus;
  },
): void {
  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/read-state`,
    {
      schema: {
        response: {
          200: ReadStateSummaryProjectionSchema,
        },
      },
    },
    (request) => {
      const session = requireHostProjectSession(request, options);
      const store = requireProjectStore(options);

      return readReadStateSummary(store.db, {
        account_ref: session.account.account_ref,
        session_created_at: session.client_session.connected_at,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/read-state/mark-read`,
    {
      schema: {
        body: MarkReadBodySchema,
        response: {
          200: MarkReadResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<MarkReadPayload>;
      }>,
    ): MarkReadResponse => {
      const session = requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const payload = request.body.payload;
      const execution = executeIdempotentCommand<MarkReadDisposition, MarkReadResult>({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "read_state.mark_read",
        target_ref: payload.scope,
        payload: {
          account_ref: session.account.account_ref,
          scope: payload.scope,
          ...(payload.up_to_event_cursor === undefined
            ? {}
            : { up_to_event_cursor: payload.up_to_event_cursor }),
        },
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: (tx) => ({
          disposition: { kind: "marked" },
          result: markReadStateScope(tx, {
            account_ref: session.account.account_ref,
            session_created_at: session.client_session.connected_at,
            scope: payload.scope,
            ...(payload.up_to_event_cursor === undefined
              ? {}
              : { up_to_event_cursor: payload.up_to_event_cursor }),
            ...(options.now === undefined ? {} : { now: options.now }),
          }),
        }),
      });
      const invalidates = readStateInvalidates();
      const response: MarkReadResponse = {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates,
      };
      if (execution.result !== undefined) {
        response.result = execution.result;
      }
      if (!execution.replayed) {
        workspaceEvents.publish<QueryInvalidateEventPayload>({
          event_type: "query.invalidate",
          payload: {
            reason: "bulk_state_change",
            message: "Read state changed.",
          },
          invalidates,
        });
      }

      return response;
    },
  );
}
