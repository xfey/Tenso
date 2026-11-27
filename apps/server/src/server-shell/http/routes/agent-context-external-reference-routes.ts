import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { redactText } from "@tutti/shared/utils";
import { ExternalReferenceTransportError } from "@tutti/relay-client";
import { ReferenceCacheError } from "../../../reference-access/cache.js";
import { ReferenceAuthorizationRequiredError } from "../../../reference-access/service.js";
import { referenceMessageLinks } from "../../../reference-access/message-links.js";
import { readMessageProjectionById } from "../../../collaboration-state/index.js";
import type { MessageId } from "@tutti/shared/ids";
import { MessageIdSchema } from "@tutti/shared/schemas/domain";
import { requireProjectStore } from "./agent-context-shared.js";
import { randomUUID } from "node:crypto";
import { WorkspaceOpsError } from "../../../workspace-ops/errors.js";
import { authorizeAgentContextRequest } from "./agent-context-auth.js";
import type { AgentContextRouteOptions } from "./agent-context-shared.js";
import { AGENT_CONTEXT_BASE_PATH } from "./agent-context-shared.js";

const ResolveMessageLinkBody = Type.Object(
  { message_id: MessageIdSchema, link_index: Type.Integer({ minimum: 0, maximum: 15 }) },
  { additionalProperties: false },
);

export function registerAgentContextExternalReferenceRoutes(
  app: FastifyInstance,
  options: AgentContextRouteOptions,
): void {
  app.post<{ Body: { message_id: MessageId; link_index: number } }>(
    `${AGENT_CONTEXT_BASE_PATH}/references/external/resolve`,
    {
      bodyLimit: 4096,
      schema: { body: ResolveMessageLinkBody },
      preValidation: async (request, reply) => {
        reply.header("cache-control", "no-store");
        if (!Value.Check(ResolveMessageLinkBody, request.body))
          return reply
            .code(400)
            .send({ kind: "unavailable", reason: "reference_message_link_invalid" });
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const controller = new AbortController();
      const invocation = {
        ...authorizeAgentContextRequest(request, options, "references:external"),
        signal: controller.signal,
      };
      const abort = () => controller.abort();
      reply.raw.once("close", abort);
      const requestRef = `eref_${randomUUID().replaceAll("-", "")}`;
      const fields = {
        request_ref: requestRef,
        invocation_ref: invocation.reference_invocation_ref,
        activity_ref: invocation.activity_ref,
        message_ref: request.body.message_id,
        link_index: request.body.link_index,
        stage: "external_reference_resolve",
      };
      const started = performance.now();
      try {
        if (!options.externalReferences)
          throw new ReferenceCacheError("external_references_not_enabled");
        const message = readMessageProjectionById(
          requireProjectStore(options).db,
          request.body.message_id,
        );
        const url = message ? referenceMessageLinks(message)[request.body.link_index] : undefined;
        if (!url) throw new ReferenceCacheError("reference_message_link_not_found");
        const source = await options.externalReferences.resolve(invocation, url);
        request.log.info(
          {
            ...fields,
            source_ref: source.source_ref,
            elapsed_ms: Math.round(performance.now() - started),
            outcome: "resolved",
          },
          "Message material resolved",
        );
        return { source, request_ref: requestRef };
      } catch (error) {
        const reason =
          error instanceof ReferenceAuthorizationRequiredError
            ? "reference_authorization_required"
            : error instanceof ReferenceCacheError
              ? error.code
              : error instanceof ExternalReferenceTransportError
                ? error.reasonCode
                : "reference_resolve_unavailable";
        request.log.warn(
          {
            ...fields,
            reason_code: reason,
            ...(error instanceof ReferenceAuthorizationRequiredError
              ? { authorization_ref: error.result.authorization.authorization_ref }
              : {}),
            elapsed_ms: Math.round(performance.now() - started),
          },
          "Message material unavailable",
        );
        return error instanceof ReferenceAuthorizationRequiredError
          ? { ...error.result, wait_timed_out: error.waitTimedOut, request_ref: requestRef }
          : { kind: "unavailable", reason, request_ref: requestRef };
      } finally {
        reply.raw.off("close", abort);
        controller.abort();
      }
    },
  );
  for (const action of ["list", "read"] as const)
    app.get<{ Querystring: { source_ref?: string } }>(
      `${AGENT_CONTEXT_BASE_PATH}/references/external${action === "read" ? "/file" : ""}`,
      {
        schema: {
          querystring:
            action === "read"
              ? Type.Object(
                  { source_ref: Type.String({ pattern: "^external_ref_[a-f0-9]{32}$" }) },
                  { additionalProperties: false },
                )
              : Type.Object({}, { additionalProperties: false }),
        },
      },
      async (request, reply) => {
        reply.header("cache-control", "no-store");
        const controller = new AbortController();
        const invocation = {
          ...authorizeAgentContextRequest(request, options, "references:external"),
          signal: controller.signal,
        };
        const abort = () => controller.abort();
        const started = performance.now();
        const diagnosticFields = {
          action,
          invocation_ref: invocation.reference_invocation_ref,
          activity_ref: invocation.activity_ref,
        };
        request.log.info(
          { ...diagnosticFields, stage: "external_reference_request" },
          "External Reference request started",
        );
        const service = options.externalReferences;
        if (!service) {
          request.log.info(
            {
              ...diagnosticFields,
              stage: "external_reference_unavailable",
              reason_code: "external_references_not_enabled",
            },
            "External Reference service unavailable",
          );
          return { kind: "unavailable", reason: "external_references_not_enabled" };
        }
        const sourceRef = request.query.source_ref;
        if (
          action === "read" &&
          (sourceRef === undefined || !/^external_ref_[a-f0-9]{32}$/u.test(sourceRef))
        )
          return { kind: "unavailable", reason: "reference_source_invalid" };
        try {
          reply.raw.once("close", abort);
          if (action === "list") {
            const items = await service.list(invocation);
            request.log.info(
              {
                ...diagnosticFields,
                stage: "external_reference_list",
                source_count: items.length,
                elapsed_ms: Math.round(performance.now() - started),
              },
              "External Reference sources listed",
            );
            return { items };
          }
          const result = await service.read(invocation, sourceRef as string);
          const { copy } = result;
          request.log.info(
            {
              stage: "external_reference_read",
              action,
              elapsed_ms: Math.round(performance.now() - started),
              invocation_ref: invocation.reference_invocation_ref,
              activity_ref: invocation.activity_ref,
              source_ref: copy.source_ref,
              revision: copy.revision,
              sha256: copy.sha256,
              cache_hit: result.cache_hit,
              size_bytes: copy.size_bytes,
            },
            "External Reference working copy ready",
          );
          let text: string | undefined;
          if (!result.content.includes(0)) {
            try {
              text = new TextDecoder("utf-8", { fatal: true }).decode(result.content);
            } catch {
              /* Binary resources are available as a controlled local working copy. */
            }
          }
          const limit = 128 * 1024;
          const safeText = text === undefined ? undefined : Buffer.from(redactText(text), "utf8");
          return {
            kind: text === undefined ? "local_file" : "text",
            ...copy,
            cache_hit: result.cache_hit,
            provenance: { origin: "external_reference", verification: "this_invocation" },
            ...(safeText === undefined
              ? {}
              : {
                  text: safeText.subarray(0, limit).toString("utf8"),
                  truncated: safeText.byteLength > limit,
                }),
          };
        } catch (error) {
          if (error instanceof ReferenceAuthorizationRequiredError) {
            request.log.info(
              {
                ...diagnosticFields,
                stage: "external_reference_authorization_required",
                authorization_ref: error.result.authorization.authorization_ref,
              },
              "Document access card requested",
            );
            return { ...error.result, wait_timed_out: error.waitTimedOut };
          }
          const reason =
            error instanceof ReferenceCacheError
              ? error.code
              : error instanceof ExternalReferenceTransportError
                ? error.reasonCode
                : error instanceof WorkspaceOpsError
                  ? "reference_cache_unsafe"
                  : "reference_read_unavailable";
          request.log.warn(
            {
              stage: "external_reference_unavailable",
              action,
              elapsed_ms: Math.round(performance.now() - started),
              invocation_ref: invocation.reference_invocation_ref,
              activity_ref: invocation.activity_ref,
              ...(sourceRef === undefined ? {} : { source_ref: sourceRef }),
              reason_code: reason,
            },
            "External Reference read unavailable",
          );
          return { kind: "unavailable", reason };
        } finally {
          reply.raw.off("close", abort);
          controller.abort();
        }
      },
    );
}
