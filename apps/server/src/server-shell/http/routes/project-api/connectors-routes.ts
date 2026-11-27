import { HostProjectBadRequestError } from "./errors.js";
import type { FastifyInstance } from "fastify";
import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  GetConnectorsResponseSchema,
  SetConnectorBodySchema,
  SetConnectorResponseSchema,
  type CommandEnvelope,
  type SetConnectorPayload,
  type SetConnectorDisposition,
} from "@tutti/shared/schemas/api";
import { readConnectors, setConnector } from "../../../../connectors/index.js";
import { executeIdempotentCommand } from "../../../command-idempotency/index.js";
import {
  requireHostProjectSession,
  requireHostProjectOwnerSession,
  requireProjectStore,
} from "./session-requirements.js";
import { requireProjectUserSkillsRoot } from "./skills-helpers.js";
import type { HostProjectApiRouteOptions } from "./types.js";

export function registerConnectorRoutes(app: FastifyInstance, options: HostProjectApiRouteOptions) {
  app.get(
    "/api/v1/connectors",
    { schema: { response: { 200: GetConnectorsResponseSchema } } },
    (request) => {
      const session = requireHostProjectSession(request, options);
      return readConnectors(
        requireProjectUserSkillsRoot(options),
        session.membership.label === "owner",
      );
    },
  );
  app.post<{ Body: CommandEnvelope<SetConnectorPayload> }>(
    "/api/v1/connectors/set",
    {
      schema: { body: SetConnectorBodySchema, response: { 200: SetConnectorResponseSchema } },
      preValidation: (request, _reply, done) => {
        const payload = request.body?.payload;
        if (
          payload &&
          typeof payload === "object" &&
          Object.keys(payload).some((key) => !["id", "enabled", "expected_revision"].includes(key))
        )
          throw new HostProjectBadRequestError("Only official connector settings are accepted");
        done();
      },
    },
    (request) => {
      requireHostProjectOwnerSession(request, options);
      const root = requireProjectUserSkillsRoot(options);
      const result = executeIdempotentCommand<SetConnectorDisposition, never>({
        db: requireProjectStore(options).db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "connectors.set",
        target_ref: request.body.payload.id,
        payload: request.body.payload,
        execute: () => ({ disposition: setConnector(root, request.body.payload) }),
      });
      return { command_id: result.command_id, disposition: result.disposition };
    },
  );
}
