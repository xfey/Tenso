import type { FastifyInstance, FastifyRequest } from "fastify";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  ActiveApprovalProjectionSchema,
  DecideApprovalBodySchema,
  DecideApprovalResponseSchema,
  type CommandEnvelope,
  type DecideApprovalPayload,
  type DecideApprovalResponse,
} from "@tutti/shared/schemas/api";

import { executeApprovalDecisionCommand } from "../../../../approvals/index.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { approvalInvalidates } from "./invalidations.js";
import { ApprovalRequestParamsSchema, type ApprovalRequestParams } from "./schemas.js";
import { requireHostProjectSession, requireProjectStore } from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";

function readActiveApproval(options: HostProjectApiRouteOptions) {
  return options.approvalManager?.getActiveApproval() ?? { state: "none" as const };
}

export function registerApprovalRoutes(
  app: FastifyInstance,
  options: HostProjectApiRouteOptions,
): void {
  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/approvals/active`,
    {
      schema: {
        response: {
          200: ActiveApprovalProjectionSchema,
        },
      },
    },
    (request) => {
      requireHostProjectSession(request, options);
      return readActiveApproval(options);
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/approvals/:approvalId/decide`,
    {
      schema: {
        params: ApprovalRequestParamsSchema,
        body: DecideApprovalBodySchema,
        response: {
          200: DecideApprovalResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Params: ApprovalRequestParams;
        Body: CommandEnvelope<DecideApprovalPayload>;
      }>,
    ): DecideApprovalResponse => {
      const session = requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const execution = executeApprovalDecisionCommand({
        db: store.db,
        ...(options.approvalManager === undefined
          ? {}
          : { approvalManager: options.approvalManager }),
        commandId: request.body.command_id as IdempotencyKey,
        approvalId: request.params.approvalId,
        decisionId: request.body.payload.decision_id,
        actor: {
          account_ref: session.account.account_ref,
          display_name: session.account.display_name,
        },
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      const response: DecideApprovalResponse = {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates: approvalInvalidates(),
      };
      if (execution.result !== undefined) {
        response.result = execution.result;
      }

      return response;
    },
  );
}
