import type { FastifyInstance, FastifyRequest } from "fastify";
import { redactText } from "@tutti/shared/utils";

import {
  VIEWER_HARD_READ_LIMIT_BYTES,
  WorkspaceOpsError,
  readViewerFile,
} from "../../../workspace-ops/index.js";
import { authorizeAgentContextRequest } from "./agent-context-auth.js";
import { AgentContextBadRequestError } from "./agent-context-errors.js";
import { boundedLimit, queryString, byteOffset } from "./agent-context-query.js";
import {
  containsUnconfirmedPlaceholders,
  isProjectDocKey,
  projectDocListItems,
  projectDocPathForKey,
  projectDocPurpose,
  projectDocUnavailableReason,
} from "./agent-context-project-docs.js";
import {
  AGENT_CONTEXT_BASE_PATH,
  PROJECT_DOC_FILE_DEFAULT_MAX_BYTES,
  PROJECT_DOC_FILE_MAX_BYTES,
  type AgentContextRouteOptions,
  requireWorkspaceRoot,
} from "./agent-context-shared.js";

export function registerAgentContextProjectDocRoutes(
  app: FastifyInstance,
  options: AgentContextRouteOptions,
): void {
  app.get(`${AGENT_CONTEXT_BASE_PATH}/project-docs`, (request) => {
    authorizeAgentContextRequest(request, options, "project-docs:list");

    return {
      docs: projectDocListItems(options),
      note: [
        "Missing or unavailable docs are not runtime failures.",
        "Use repository inspection and explicit human context when the current turn needs",
        "to create or reason about missing project docs.",
      ].join(" "),
    };
  });

  app.get(
    `${AGENT_CONTEXT_BASE_PATH}/project-docs/file`,
    (
      request: FastifyRequest<{
        Querystring: Record<string, unknown>;
      }>,
    ) => {
      authorizeAgentContextRequest(request, options, "project-docs:read");
      const docKey = queryString(request.query.doc_key);
      if (docKey === undefined || !isProjectDocKey(docKey)) {
        throw new AgentContextBadRequestError("Project doc key is invalid");
      }
      const path = projectDocPathForKey(docKey);
      const maxBytes = Math.min(
        boundedLimit(request.query.max_bytes, {
          default: PROJECT_DOC_FILE_DEFAULT_MAX_BYTES,
          max: PROJECT_DOC_FILE_MAX_BYTES,
        }),
        VIEWER_HARD_READ_LIMIT_BYTES,
      );

      try {
        const file = readViewerFile({
          workspaceRoot: requireWorkspaceRoot(options),
          path,
          maxBytes,
          offsetBytes: byteOffset(request.query.offset),
          ...(queryString(request.query.blob_oid)
            ? { expectedBlobOid: queryString(request.query.blob_oid)! }
            : {}),
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        if (file.content.kind !== "text") {
          return {
            kind: "unavailable",
            doc_key: docKey,
            path,
            status: "unreadable",
            reason: file.content.reason,
            message: "Project doc exists but is not readable as bounded UTF-8 text.",
          };
        }

        const text = redactText(file.content.text);
        const containsUnconfirmed = containsUnconfirmedPlaceholders(text);
        return {
          kind: "text",
          doc_key: docKey,
          path: file.file.path,
          name: file.file.name,
          purpose: projectDocPurpose(docKey),
          text,
          truncated: file.content.truncated,
          bytes_read: file.content.bytes_returned,
          ...(file.content.truncated
            ? { next_offset: byteOffset(request.query.offset) + file.content.bytes_returned }
            : {}),
          blob_oid: file.file.blob_oid,
          contains_unconfirmed_placeholders: containsUnconfirmed,
          ...(containsUnconfirmed
            ? {
                completeness_hint:
                  "This project doc contains unconfirmed placeholders; " +
                  "treat those sections as unresolved context.",
              }
            : {}),
        };
      } catch (error) {
        if (error instanceof WorkspaceOpsError) {
          const reason = projectDocUnavailableReason(error);
          return {
            kind: "unavailable",
            doc_key: docKey,
            path,
            status: reason === "missing" ? "missing" : "unavailable",
            reason,
            message:
              reason === "missing"
                ? "Project doc has not been created yet."
                : "Project doc is not currently readable through the context API.",
          };
        }

        throw error;
      }
    },
  );
}
