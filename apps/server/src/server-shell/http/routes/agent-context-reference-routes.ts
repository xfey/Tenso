import type { FastifyInstance, FastifyRequest } from "fastify";
import { redactText } from "@tutti/shared/utils";

import {
  VIEWER_HARD_READ_LIMIT_BYTES,
  WorkspaceOpsError,
  readReferenceSummaryIndex,
  readViewerFile,
  referenceSummaryProjectionForEntry,
} from "../../../workspace-ops/index.js";
import { authorizeAgentContextRequest } from "./agent-context-auth.js";
import { AgentContextBadRequestError } from "./agent-context-errors.js";
import { boundedLimit, pageByOffset, queryString, byteOffset } from "./agent-context-query.js";
import {
  mapReferenceUnavailableReason,
  localReferenceProvenance,
  managedReferencePaths,
  referenceListItems,
} from "./agent-context-references.js";
import {
  AGENT_CONTEXT_BASE_PATH,
  REFERENCE_FILE_DEFAULT_MAX_BYTES,
  REFERENCE_FILE_MAX_BYTES,
  REFERENCES_LIMIT_DEFAULT,
  REFERENCES_LIMIT_MAX,
  type AgentContextRouteOptions,
  requireWorkspaceRoot,
} from "./agent-context-shared.js";

export function registerAgentContextReferenceRoutes(
  app: FastifyInstance,
  options: AgentContextRouteOptions,
): void {
  app.get(
    `${AGENT_CONTEXT_BASE_PATH}/references`,
    (
      request: FastifyRequest<{
        Querystring: Record<string, unknown>;
      }>,
    ) => {
      const invocation = authorizeAgentContextRequest(request, options, "references:list");
      const started = performance.now();
      request.log.info(
        {
          stage: "local_reference_request",
          action: "list",
          invocation_ref: invocation.reference_invocation_ref,
        },
        "Local Reference request started",
      );
      const query = request.query;
      const limit = boundedLimit(query.limit, {
        default: REFERENCES_LIMIT_DEFAULT,
        max: REFERENCES_LIMIT_MAX,
      });
      const items = referenceListItems(options);

      const cursor = queryString(query.cursor);
      const page = pageByOffset(items, {
        endpoint: "references",
        ...(cursor === undefined ? {} : { cursor }),
        limit,
      });

      request.log.info(
        {
          stage: "local_reference_list",
          invocation_ref: invocation.reference_invocation_ref,
          source_count: page.items.length,
          elapsed_ms: Math.round(performance.now() - started),
        },
        "Local References listed; remote freshness not checked",
      );

      return {
        items: page.items,
        page: {
          ...(page.page.next_cursor === undefined ? {} : { next_cursor: page.page.next_cursor }),
          limit: page.page.limit,
        },
      };
    },
  );

  app.get(
    `${AGENT_CONTEXT_BASE_PATH}/references/file`,
    (
      request: FastifyRequest<{
        Querystring: Record<string, unknown>;
      }>,
    ) => {
      const invocation = authorizeAgentContextRequest(request, options, "references:read");
      const started = performance.now();
      const diagnosticFields = {
        invocation_ref: invocation.reference_invocation_ref,
        action: "read",
      };
      request.log.info(
        { ...diagnosticFields, stage: "local_reference_request" },
        "Local Reference request started",
      );
      const path = queryString(request.query.path);
      if (path === undefined || path.trim() === "") {
        throw new AgentContextBadRequestError("Reference path is required");
      }
      const maxBytes = Math.min(
        boundedLimit(request.query.max_bytes, {
          default: REFERENCE_FILE_DEFAULT_MAX_BYTES,
          max: REFERENCE_FILE_MAX_BYTES,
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
        const summary = referenceSummaryProjectionForEntry({
          entry: file.file,
          summaries: readReferenceSummaryIndex({ workspaceRoot: requireWorkspaceRoot(options) }),
        });
        const provenance = localReferenceProvenance(file.file.path, managedReferencePaths(options));
        request.log.info(
          {
            ...diagnosticFields,
            stage: "local_reference_read",
            ...provenance,
            result_kind: file.content.kind,
            elapsed_ms: Math.round(performance.now() - started),
          },
          "Local Reference read; remote freshness not checked",
        );
        if (file.content.kind !== "text") {
          return {
            kind: "unavailable",
            path,
            reason: file.content.reason,
            summary,
            provenance,
          };
        }

        return {
          kind: "text",
          path: file.file.path,
          name: file.file.name,
          summary,
          provenance,
          text: redactText(file.content.text),
          truncated: file.content.truncated,
          bytes_read: file.content.bytes_returned,
          ...(file.content.truncated
            ? { next_offset: byteOffset(request.query.offset) + file.content.bytes_returned }
            : {}),
          blob_oid: file.file.blob_oid,
        };
      } catch (error) {
        request.log.warn(
          {
            ...diagnosticFields,
            stage: "local_reference_unavailable",
            reason_code:
              error instanceof WorkspaceOpsError ? error.code : "reference_read_unavailable",
            elapsed_ms: Math.round(performance.now() - started),
          },
          "Local Reference read unavailable",
        );
        if (error instanceof WorkspaceOpsError) {
          return {
            kind: "unavailable",
            path,
            reason: mapReferenceUnavailableReason(error),
          };
        }

        throw error;
      }
    },
  );
}
