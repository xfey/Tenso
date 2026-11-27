import { isPrefixedId, ID_PREFIXES } from "@tutti/shared/ids";
import { redactText } from "@tutti/shared/utils";
import type { FastifyInstance, FastifyRequest } from "fastify";

import {
  readMainChatMessageWindow,
  readMessageProjectionById,
} from "../../../collaboration-state/index.js";
import { messageAuthorNameForModel, messageTextForModel } from "../../../collaboration-state/message-context.js";
import { externalReferenceMessageContext } from "../../../reference-access/message-context.js";
import { authorizeAgentContextRequest } from "./agent-context-auth.js";
import { AgentContextBadRequestError } from "./agent-context-errors.js";
import { boundedLimit, byteOffset, queryString, truncateText } from "./agent-context-query.js";
import {
  AGENT_CONTEXT_BASE_PATH,
  MESSAGE_BODY_MAX_CHARS,
  MESSAGE_LIMIT_DEFAULT,
  MESSAGE_LIMIT_MAX,
  type AgentContextRouteOptions,
  requireProjectStore,
} from "./agent-context-shared.js";

export function registerAgentContextMessageRoutes(
  app: FastifyInstance,
  options: AgentContextRouteOptions,
): void {
  app.get<{ Params: { messageId: string }; Querystring: Record<string, unknown> }>(
    `${AGENT_CONTEXT_BASE_PATH}/messages/:messageId`,
    (request) => {
      authorizeAgentContextRequest(request, options, "messages:read");
      const id = request.params.messageId;
      if (!isPrefixedId(id, ID_PREFIXES.message))
        throw new AgentContextBadRequestError("Message id is invalid");
      const message = readMessageProjectionById(requireProjectStore(options).db, id);
      if (!message || message.scope.kind !== "main_chat")
        throw new AgentContextBadRequestError("Message is unavailable");
      const body = redactText(messageTextForModel(message));
      const offset = byteOffset(request.query.offset);
      if (offset > body.length || (offset > 0 && /[\uDC00-\uDFFF]/u.test(body[offset] ?? "")))
        throw new AgentContextBadRequestError("Message offset is invalid");
      const limit = boundedLimit(request.query.max_chars, { default: 6_000, max: 64_000 });
      let end = Math.min(body.length, offset + limit);
      if (end < body.length && /[\uD800-\uDBFF]/u.test(body[end - 1]!)) end--;
      if (end === offset && offset < body.length)
        throw new AgentContextBadRequestError("max_chars must fit at least one character");
      return {
        message_id: id,
        body: body.slice(offset, end),
        body_truncated: end < body.length,
        ...(end < body.length ? { next_offset: end } : {}),
      };
    },
  );
  app.get(
    `${AGENT_CONTEXT_BASE_PATH}/messages`,
    (
      request: FastifyRequest<{
        Querystring: Record<string, unknown>;
      }>,
    ) => {
      authorizeAgentContextRequest(request, options, "messages:read");
      const query = request.query;
      const scope = queryString(query.scope) ?? "main_chat";
      if (scope !== "main_chat") {
        throw new AgentContextBadRequestError("Message scope is invalid");
      }
      const anchorParam = queryString(query.anchor);
      if (anchorParam !== undefined && anchorParam !== "latest" && anchorParam !== "start") {
        throw new AgentContextBadRequestError("Message anchor is invalid");
      }
      const anchor: "latest" | "start" | undefined =
        anchorParam === "latest" || anchorParam === "start" ? anchorParam : undefined;
      const cursor = queryString(query.cursor);
      const limit = boundedLimit(query.limit, {
        default: MESSAGE_LIMIT_DEFAULT,
        max: MESSAGE_LIMIT_MAX,
      });
      const windowOptions =
        cursor === undefined
          ? {
              limit,
              ...(anchor === undefined ? {} : { anchor }),
            }
          : {
              limit,
              before: cursor,
            };
      const window = readMainChatMessageWindow(requireProjectStore(options).db, windowOptions);

      return {
        scope: "main_chat",
        items: window.items.map((message) => {
          const body = truncateText(messageTextForModel(message), MESSAGE_BODY_MAX_CHARS);
          return {
            message_id: message.id,
            created_at: message.created_at,
            author: {
              kind: message.author.kind,
              display_name: messageAuthorNameForModel(message) ?? message.author.kind,
            },
            body: body.text,
            body_truncated: body.truncated,
            ...(body.truncated ? { body_read_path: `/messages/${message.id}` } : {}),
            ...externalReferenceMessageContext(message.refs),
            ...(message.refs?.reference_file === undefined
              ? {}
              : {
                  refs: {
                    reference_file: {
                      path: message.refs.reference_file.path,
                      name: message.refs.reference_file.name,
                      category: message.refs.reference_file.category,
                    },
                  },
                }),
          };
        }),
        page: {
          ...(window.window.older_cursor === undefined
            ? {}
            : { next_cursor: window.window.older_cursor }),
          ...(window.window.newer_cursor === undefined
            ? {}
            : { previous_cursor: window.window.newer_cursor }),
          has_older: window.window.has_older,
          has_newer: window.window.has_newer,
          limit: window.window.limit,
        },
      };
    },
  );
}
