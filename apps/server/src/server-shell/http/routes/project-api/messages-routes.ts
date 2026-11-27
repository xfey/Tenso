import { ARTIFACT_FEEDBACK_MAX_SERIALIZED_BYTES } from "@tutti/shared/schemas/api";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import { MessageIdSchema } from "@tutti/shared/schemas/domain";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  GetMessagesRequestSchema,
  ChatRequestStatusSchema,
  MessageWindowSchema,
  SendMainChatMessageBodySchema,
  SendMainChatMessageResponseSchema,
  type CommandEnvelope,
  type GetMessagesRequest,
  type SendMainChatMessagePayload,
  type SendMainChatMessageResponse,
} from "@tutti/shared/schemas/api";

import { createArtifactFeedbackMessage } from "../../../../artifact-feedback/index.js";
import type { ArtifactPreviewManager } from "../../../../artifacts/index.js";
import { ingestMainChatMessage } from "../../../../collaboration-ingestion/index.js";
import { readMainChatMessageWindow } from "../../../../collaboration-state/index.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import {
  requireValidMessageWindowRequest,
  requireValidSendMainChatPayload,
} from "./payload-validation.js";
import {
  requireHostProjectSession,
  requireProjectStore,
  requireWorkspaceRoot,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";
import { HostProjectNotFoundError, HostProjectBadRequestError } from "./errors.js";
import { chatRequestStatus, readChatRequest } from "../../../../chat-assistant/requests.js";

export function registerMessagesRoutes(
  app: FastifyInstance,
  {
    options,
    workspaceEvents,
    artifactPreviewManager,
  }: {
    options: HostProjectApiRouteOptions;
    workspaceEvents: WorkspaceEventBus;
    artifactPreviewManager: ArtifactPreviewManager;
  },
): void {
  app.get<{ Params: { messageId: string } }>(
    `${HOST_PROJECT_API_BASE_PATH}/chat-requests/:messageId`,
    {
      preValidation: (request, _reply, done) =>
        done(
          Object.keys(request.query as object).length === 0
            ? undefined
            : new HostProjectBadRequestError("Request status does not accept query parameters"),
        ),
      schema: {
        params: Type.Object({ messageId: MessageIdSchema }, { additionalProperties: false }),
        querystring: Type.Object({}, { additionalProperties: false }),
        response: { 200: ChatRequestStatusSchema },
      },
    },
    (request: FastifyRequest<{ Params: { messageId: string } }>, reply) => {
      requireHostProjectSession(request, options);
      reply.header("cache-control", "no-store");
      const record = readChatRequest(requireProjectStore(options).db, request.params.messageId);
      if (record === null) throw new HostProjectNotFoundError();
      return chatRequestStatus(record);
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/messages`,
    {
      schema: {
        querystring: GetMessagesRequestSchema,
        response: {
          200: MessageWindowSchema,
        },
      },
    },
    (request: FastifyRequest<{ Querystring: GetMessagesRequest }>) => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      return readMainChatMessageWindow(store.db, requireValidMessageWindowRequest(request.query));
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/messages`,
    {
      bodyLimit: ARTIFACT_FEEDBACK_MAX_SERIALIZED_BYTES + 4096,
      schema: {
        body: SendMainChatMessageBodySchema,
        response: {
          200: SendMainChatMessageResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<SendMainChatMessagePayload>;
      }>,
    ): SendMainChatMessageResponse => {
      const session = requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const payload = requireValidSendMainChatPayload(request.body.payload);
      return ingestMainChatMessage({
        store,
        events: workspaceEvents,
        commandId: request.body.command_id as IdempotencyKey,
        payload,
        author: session.account,
        ...(options.now === undefined ? {} : { now: options.now }),
        materialize: () => {
          if ("artifact_feedback" in payload) {
            const projection = artifactPreviewManager.readProjection({
              workspaceRoot: requireWorkspaceRoot(options),
            });
            if (
              projection.artifact.status !== "declared" ||
              projection.artifact.preview.status !== "ready"
            ) {
              return {
                kind: "rejected",
                disposition: { kind: "artifact_unavailable" },
              };
            }
            if (
              projection.artifact.preview_generation !==
              payload.artifact_feedback.expected_preview_generation
            ) {
              return {
                kind: "rejected",
                disposition: { kind: "artifact_changed" },
              };
            }
            const feedbackMessage = createArtifactFeedbackMessage({
              artifactTitle: projection.artifact.artifact.title,
              feedback: payload.artifact_feedback,
            });
            return {
              kind: "message",
              body: feedbackMessage.body,
              refs: { artifact_feedback: feedbackMessage.ref },
            };
          }

          return { kind: "message", body: payload.body };
        },
        ...(options.controlPlane === undefined
          ? {}
          : {
              scratchpadSource: {
                notify: (message) => options.controlPlane?.notifyScratchpadSourceChanged(message),
              },
            }),
        ...(options.chatAssistant === undefined ? {} : { chatAssistant: options.chatAssistant }),
      });
    },
  );
}
