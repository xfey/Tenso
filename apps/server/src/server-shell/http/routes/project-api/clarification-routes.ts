import type { FastifyInstance, FastifyRequest } from "fastify";

import type { ClarificationThreadRef, IdempotencyKey } from "@tutti/shared/ids";
import {
  ActiveClarificationProjectionSchema,
  GetClarificationRoundMessagesRequestSchema,
  GetClarificationRoundResponseSchema,
  GetClarificationThreadResponseSchema,
  MessageWindowSchema,
  SendClarificationRoundMessageBodySchema,
  SendClarificationRoundMessageResponseSchema,
  SubmitClarificationRoundBodySchema,
  SubmitClarificationRoundResponseSchema,
  type CommandEnvelope,
  type GetClarificationRoundMessagesRequest,
  type SendClarificationRoundMessagePayload,
  type SendClarificationRoundMessageResponse,
  type SubmitClarificationRoundPayload,
  type SubmitClarificationRoundResponse,
} from "@tutti/shared/schemas/api";

import {
  readActiveClarificationProjection,
  readClarificationRoundMessagesWindow,
  readClarificationRoundProjection,
  readClarificationThreadResponse,
} from "../../../../collaboration-state/index.js";
import {
  ingestClarificationMessage,
  submitClarificationAnswers,
} from "../../../../collaboration-ingestion/index.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { HostProjectNotFoundError } from "./errors.js";
import {
  requireValidMessageWindowRequest,
  requireValidRoundMessagePayload,
} from "./payload-validation.js";
import {
  ClarificationRoundParamsSchema,
  ClarificationThreadParamsSchema,
  type ClarificationRoundParams,
  type ClarificationThreadParams,
} from "./schemas.js";
import {
  requireControlPlane,
  requireHostProjectSession,
  requireProjectStore,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";

export function registerClarificationRoutes(
  app: FastifyInstance,
  options: HostProjectApiRouteOptions,
): void {
  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/clarifications/active`,
    {
      schema: {
        response: {
          200: ActiveClarificationProjectionSchema,
        },
      },
    },
    (request) => {
      requireHostProjectSession(request, options);
      return readActiveClarificationProjection(requireProjectStore(options).db);
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/clarifications/:threadId`,
    {
      schema: {
        params: ClarificationThreadParamsSchema,
        response: {
          200: GetClarificationThreadResponseSchema,
        },
      },
    },
    (request: FastifyRequest<{ Params: ClarificationThreadParams }>) => {
      requireHostProjectSession(request, options);
      const projection = readClarificationThreadResponse(
        requireProjectStore(options).db,
        request.params.threadId,
      );
      if (projection === null) {
        throw new HostProjectNotFoundError("Clarification thread was not found");
      }

      return projection;
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/clarifications/rounds/:roundId`,
    {
      schema: {
        params: ClarificationRoundParamsSchema,
        response: {
          200: GetClarificationRoundResponseSchema,
        },
      },
    },
    (request: FastifyRequest<{ Params: ClarificationRoundParams }>) => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const round = readClarificationRoundProjection(store.db, request.params.roundId);
      if (round === null) {
        throw new HostProjectNotFoundError("Clarification round was not found");
      }
      const thread = readClarificationThreadResponse(
        store.db,
        round.thread_id as ClarificationThreadRef,
      );
      if (thread === null) {
        throw new HostProjectNotFoundError("Clarification thread was not found");
      }

      return {
        thread: thread.thread,
        round,
      };
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/clarifications/rounds/:roundId/messages`,
    {
      schema: {
        params: ClarificationRoundParamsSchema,
        querystring: GetClarificationRoundMessagesRequestSchema,
        response: {
          200: MessageWindowSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Params: ClarificationRoundParams;
        Querystring: GetClarificationRoundMessagesRequest;
      }>,
    ) => {
      requireHostProjectSession(request, options);
      const window = readClarificationRoundMessagesWindow(
        requireProjectStore(options).db,
        request.params.roundId,
        requireValidMessageWindowRequest(request.query),
      );
      if (window === null) {
        throw new HostProjectNotFoundError("Clarification round was not found");
      }

      return window;
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/clarifications/rounds/:roundId/messages`,
    {
      schema: {
        params: ClarificationRoundParamsSchema,
        body: SendClarificationRoundMessageBodySchema,
        response: {
          200: SendClarificationRoundMessageResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Params: ClarificationRoundParams;
        Body: CommandEnvelope<SendClarificationRoundMessagePayload>;
      }>,
    ): SendClarificationRoundMessageResponse => {
      const session = requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const controlPlane = requireControlPlane(options);
      const payload = requireValidRoundMessagePayload(request.body.payload);
      return ingestClarificationMessage({
        store,
        controlPlane,
        commandId: request.body.command_id as IdempotencyKey,
        roundId: request.params.roundId,
        payload,
        author: {
          account_ref: session.account.account_ref,
          display_name: session.account.display_name,
          avatar: session.account.avatar,
        },
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.chatAssistant === undefined ? {} : { chatAssistant: options.chatAssistant }),
      });
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/clarifications/rounds/:roundId/submit`,
    {
      schema: {
        params: ClarificationRoundParamsSchema,
        body: SubmitClarificationRoundBodySchema,
        response: {
          200: SubmitClarificationRoundResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Params: ClarificationRoundParams;
        Body: CommandEnvelope<SubmitClarificationRoundPayload>;
      }>,
    ): SubmitClarificationRoundResponse => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const controlPlane = requireControlPlane(options);
      return submitClarificationAnswers({
        store,
        controlPlane,
        commandId: request.body.command_id as IdempotencyKey,
        roundId: request.params.roundId,
        payload: request.body.payload,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
    },
  );
}
