import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { IdempotencyKeySchema } from "@tutti/shared/schemas/domain";
import { PROJECT_TRIAL_POLICY } from "@tutti/shared/schemas/internal";
import { serializeRuntimeLogLine } from "@tutti/shared/utils";
import { NativeAuthorityTransportError } from "@tutti/relay-client";
import { appendHostLogLine, getHostLogFilePath } from "../cli/machine-local.js";
import { ManagedLocalStateError } from "../managed-access/private-store.js";
import { LocalConsoleProjectError } from "./project-service.js";
import { LocalConsoleOperationConflictError } from "./operation-coordinator.js";
import { LaunchError } from "../cli/errors.js";
import {
  type LocalConsoleManagedProjectService,
  ManagedDraftInputSchema,
} from "./managed-project-service.js";
import type { ReadLocalConsoleSession } from "./session.js";

const ReadSchema = Type.Object(
  { request_ref: IdempotencyKeySchema },
  { additionalProperties: false },
);
const ConfirmSchema = Type.Object(
  { request_ref: IdempotencyKeySchema, trial_consent: Type.Literal(PROJECT_TRIAL_POLICY) },
  { additionalProperties: false },
);
export function registerLocalConsoleManagedProjectRoutes(
  app: FastifyInstance,
  options: {
    service: LocalConsoleManagedProjectService;
    tuttiHome: string;
    requireSession: (request: FastifyRequest, csrf: boolean) => ReadLocalConsoleSession;
  },
) {
  for (const operation of [
    "usage",
    "prepare",
    "authorize",
    "read",
    "reconcile",
    "validate",
    "launch",
  ] as const) {
    app.post(
      operation === "usage"
        ? "/local-console/v1/account/managed-usage"
        : `/local-console/v1/managed-projects/${operation}`,
      {
        bodyLimit: 8192,
        errorHandler: (error, request, reply) => {
          if (
            error.code !== "FST_ERR_CTP_INVALID_JSON_BODY" &&
            error.code !== "FST_ERR_CTP_BODY_TOO_LARGE"
          )
            throw error;
          const status = error.code === "FST_ERR_CTP_BODY_TOO_LARGE" ? 413 : 400;
          void reply
            .code(status)
            .header("cache-control", "no-store")
            .header("x-tutti-request-id", request.id)
            .send({
              error: {
                code: status === 413 ? "payload_too_large" : "managed_creation_input_invalid",
                request_id: request.id,
                retryable: false,
              },
            });
        },
        onError: (request, _reply, error, done) => {
          // Parser, loopback, cookie and CSRF rejection precede the operation handler.
          // Never record error.message: JSON parser errors may include request content.
          observeManagedCreation(
            options.tuttiHome,
            request.id,
            operation,
            "rejected",
            error.statusCode === 401
              ? "session_required"
              : error.statusCode === 403
                ? "request_origin_or_csrf_rejected"
                : error.statusCode === 413
                  ? "payload_too_large"
                  : "managed_http_rejected",
          );
          done();
        },
      },
      async (request, reply) => {
        const diagnostic = request.id;
        reply.header("x-tutti-request-id", diagnostic);
        const session = options.requireSession(request, true);
        if (!session.accountReady) {
          observeManagedCreation(
            options.tuttiHome,
            diagnostic,
            operation,
            "rejected",
            "account_required",
          );
          return reply.code(401).send({
            error: { code: "account_required", request_id: diagnostic, retryable: false },
          });
        }
        const observe = (
          status: "succeeded" | "rejected",
          reason?: string,
          upstreamRequestId?: string,
        ) => {
          observeManagedCreation(
            options.tuttiHome,
            diagnostic,
            operation,
            status,
            reason,
            upstreamRequestId,
          );
        };
        try {
          if (Object.keys(request.query as object).length)
            throw new ManagedLocalStateError("managed_creation_input_invalid");
          let result: unknown;
          if (operation === "usage") {
            if (!Value.Check(Type.Object({}, { additionalProperties: false }), request.body))
              throw new ManagedLocalStateError("managed_creation_input_invalid");
            result = await options.service.readAccountUsage(
              session.context,
              session.accountHandoff?.token,
            );
            const current = options.requireSession(request, true);
            if (
              !current.accountReady ||
              current.accountHandoff?.token !== session.accountHandoff?.token
            )
              throw new ManagedLocalStateError("console_setup_access_invalid");
          } else if (operation === "prepare") {
            if (!Value.Check(ManagedDraftInputSchema, request.body))
              throw new ManagedLocalStateError("managed_creation_input_invalid");
            result = await options.service.prepare(request.body, session.context);
          } else if (operation === "authorize") {
            if (!Value.Check(ConfirmSchema, request.body))
              throw new ManagedLocalStateError("managed_creation_input_invalid");
            result = await options.service.authorize(
              request.body.request_ref,
              session.context,
              session.accountHandoff?.token,
            );
          } else {
            if (!Value.Check(ReadSchema, request.body))
              throw new ManagedLocalStateError("managed_creation_input_invalid");
            result = await options.service[operation](request.body.request_ref, session.context);
          }
          observe("succeeded");
          return result;
        } catch (error) {
          const code =
            error instanceof ManagedLocalStateError ||
            error instanceof LocalConsoleProjectError ||
            error instanceof LocalConsoleOperationConflictError ||
            error instanceof LaunchError ||
            error instanceof NativeAuthorityTransportError
              ? error.code
              : "managed_creation_unavailable";
          const status =
            error instanceof NativeAuthorityTransportError
              ? (error.status ?? 503)
              : error instanceof LocalConsoleProjectError
                ? error.statusCode
                : code === "managed_creation_input_invalid"
                  ? 400
                  : 409;
          observe(
            "rejected",
            code,
            error instanceof NativeAuthorityTransportError ? error.requestId : undefined,
          );
          return reply
            .code(status)
            .send({ error: { code, request_id: diagnostic, retryable: false } });
        }
      },
    );
  }
}

function observeManagedCreation(
  tuttiHome: string,
  diagnostic: string,
  stage: string,
  status: "succeeded" | "rejected",
  reason?: string,
  upstreamRequestId?: string,
) {
  try {
    appendHostLogLine(
      getHostLogFilePath(tuttiHome),
      serializeRuntimeLogLine({
        service: "host",
        component: "managed-creation",
        level: status === "succeeded" ? "info" : "warn",
        message: "Native managed creation operation",
        fields: {
          request_id: diagnostic,
          stage,
          status,
          ...(reason === undefined ? {} : { reason_code: reason }),
          ...(upstreamRequestId === undefined ? {} : { relay_request_id: upstreamRequestId }),
        },
        now: () => new Date(),
      }),
    );
  } catch {
    /* Diagnostics cannot alter authorization or disclose private failures. */
  }
}
