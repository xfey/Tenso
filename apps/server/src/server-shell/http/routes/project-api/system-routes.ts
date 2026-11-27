import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  UpdateProjectDescriptionBodySchema,
  UpdateProjectDescriptionResponseSchema,
  UpdateProjectDisplayNameBodySchema,
  UpdateProjectDisplayNameResponseSchema,
  GetProviderModelsResponseSchema,
  UpdateProviderDefaultModelBodySchema,
  UpdateProviderDefaultModelResponseSchema,
  type CommandEnvelope,
  type QueryInvalidateEventPayload,
  type UpdateProjectDescriptionDisposition,
  type UpdateProjectDescriptionPayload,
  type UpdateProjectDescriptionResponse,
  type UpdateProjectDescriptionResult,
  type UpdateProjectDisplayNameDisposition,
  type UpdateProjectDisplayNamePayload,
  type UpdateProjectDisplayNameResponse,
  type UpdateProjectDisplayNameResult,
  type ProviderConfigChangedEventPayload,
  type UpdateProviderDefaultModelDisposition,
  type UpdateProviderDefaultModelPayload,
  type UpdateProviderDefaultModelResponse,
} from "@tutti/shared/schemas/api";
import {
  BootstrapResponseSchema,
  GetEventsRequestSchema,
  OpenApiDocumentProjectionSchema,
  ProviderConfigProjectionSchema,
  ProviderUsageProjectionSchema,
  SessionResponseSchema,
  WorkspaceResponseSchema,
  type GetEventsRequest,
} from "./schemas.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";
import {
  decideCommandIdempotencyReplay,
  executeIdempotentCommand,
  readCommandIdempotencyRecord,
} from "../../../command-idempotency/index.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { HostProjectStoreUnavailableError } from "./errors.js";
import { openWorkspaceEventStream } from "./events-stream.js";
import { projectMetadataInvalidates, providerConfigInvalidates } from "./invalidations.js";
import { buildHostProjectOpenApiDocument } from "./openapi.js";
import {
  requireValidProjectDescriptionPayload,
  requireValidProjectDisplayNamePayload,
} from "./payload-validation.js";
import {
  requireHostProjectSession,
  requireHostProjectOwnerSession,
  requireProjectStore,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions, HostProviderConfigProjection } from "./types.js";
import { buildBootstrapSnapshots, resolveWorkspaceProjection } from "./workspace-projections.js";

const providerModelCommandTails = new WeakMap<HostProjectApiRouteOptions, Promise<void>>();

async function withProviderModelCommandLock<T>(
  options: HostProjectApiRouteOptions,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = providerModelCommandTails.get(options) ?? Promise.resolve();
  let release: () => void = () => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  providerModelCommandTails.set(options, tail);

  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (providerModelCommandTails.get(options) === tail) {
      providerModelCommandTails.delete(options);
    }
  }
}

function requireProviderModelService(options: HostProjectApiRouteOptions) {
  if (options.providerModel === undefined) {
    throw new HostProjectStoreUnavailableError();
  }

  return options.providerModel;
}

function updateProjectDisplayName(
  options: HostProjectApiRouteOptions,
  payload: UpdateProjectDisplayNamePayload,
): {
  disposition: UpdateProjectDisplayNameDisposition;
  result: UpdateProjectDisplayNameResult;
} {
  const currentName = options.project.display_name;
  const nextName = payload.display_name;
  if (currentName === nextName) {
    return {
      disposition: { kind: "unchanged" },
      result: { project: { display_name: currentName } },
    };
  }

  options.updateProjectDisplayName?.(nextName);
  options.project.display_name = nextName;

  return {
    disposition: { kind: "updated" },
    result: { project: { display_name: nextName } },
  };
}

function updateProjectDescription(
  options: HostProjectApiRouteOptions,
  payload: UpdateProjectDescriptionPayload,
): {
  disposition: UpdateProjectDescriptionDisposition;
  result: UpdateProjectDescriptionResult;
} {
  const currentDescription = options.project.description ?? "";
  const nextDescription = payload.description;
  if (currentDescription === nextDescription) {
    return {
      disposition: { kind: "unchanged" },
      result: { project: { description: currentDescription } },
    };
  }

  options.updateProjectDescription?.(nextDescription);
  if (nextDescription.length === 0) {
    delete options.project.description;
  } else {
    options.project.description = nextDescription;
  }

  return {
    disposition: { kind: "updated" },
    result: { project: { description: nextDescription } },
  };
}

export function registerSystemRoutes(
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
    `${HOST_PROJECT_API_BASE_PATH}/openapi.json`,
    {
      schema: {
        response: {
          200: OpenApiDocumentProjectionSchema,
        },
      },
    },
    () => buildHostProjectOpenApiDocument(),
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/events`,
    {
      schema: {
        querystring: GetEventsRequestSchema,
      },
    },
    (request: FastifyRequest<{ Querystring: GetEventsRequest }>, reply: FastifyReply) => {
      requireHostProjectSession(request, options);
      openWorkspaceEventStream({ request, reply, events: workspaceEvents });
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/provider/config`,
    {
      schema: {
        response: {
          200: ProviderConfigProjectionSchema,
        },
      },
    },
    (request) => {
      requireHostProjectSession(request, options);
      return options.getProviderConfig?.() ?? { status: "not_configured" };
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/provider/models`,
    {
      schema: {
        response: {
          200: GetProviderModelsResponseSchema,
        },
      },
    },
    async (request) => {
      requireHostProjectOwnerSession(request, options);
      return await requireProviderModelService(options).discover();
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/provider/default-model`,
    {
      schema: {
        body: UpdateProviderDefaultModelBodySchema,
        response: {
          200: UpdateProviderDefaultModelResponseSchema,
        },
      },
    },
    async (
      request: FastifyRequest<{
        Body: CommandEnvelope<UpdateProviderDefaultModelPayload>;
      }>,
    ): Promise<UpdateProviderDefaultModelResponse> => {
      requireHostProjectOwnerSession(request, options);
      const store = requireProjectStore(options);
      const providerModel = requireProviderModelService(options);

      return await withProviderModelCommandLock(options, async () => {
        const command = {
          command_name: "provider.update_default_model",
          target_ref: `provider:${options.project.project_id}`,
          payload: request.body.payload,
        };
        const replay = decideCommandIdempotencyReplay(
          readCommandIdempotencyRecord(store.db, request.body.command_id as IdempotencyKey),
          command,
        );
        const updated =
          replay.kind === "start" ? await providerModel.update(request.body.payload) : undefined;
        const execution = executeIdempotentCommand<
          UpdateProviderDefaultModelDisposition,
          HostProviderConfigProjection
        >({
          db: store.db,
          command_id: request.body.command_id as IdempotencyKey,
          ...command,
          ...(options.now === undefined ? {} : { now: options.now }),
          execute: () => {
            if (updated === undefined) {
              throw new Error("Provider model update was not prepared");
            }
            return {
              disposition: updated.disposition,
              ...(updated.provider_config === undefined ? {} : { result: updated.provider_config }),
            };
          },
        });
        const shouldRefresh =
          execution.disposition.kind === "updated" ||
          execution.disposition.kind === "stale_default_model";
        const invalidates = shouldRefresh ? providerConfigInvalidates() : [];
        const response: UpdateProviderDefaultModelResponse = {
          command_id: execution.command_id,
          disposition: execution.disposition,
          invalidates,
        };

        if (
          !execution.replayed &&
          execution.disposition.kind === "updated" &&
          execution.result?.status === "configured"
        ) {
          workspaceEvents.publish<ProviderConfigChangedEventPayload>({
            event_type: "provider_config.changed",
            payload: { provider_config: execution.result },
            invalidates,
          });
        }

        return response;
      });
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/provider/usage`,
    {
      schema: {
        response: {
          200: ProviderUsageProjectionSchema,
        },
      },
    },
    (request) => {
      requireHostProjectSession(request, options);
      return options.getProviderUsage?.() ?? { total_tokens: 0 };
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/session`,
    {
      schema: {
        response: {
          200: SessionResponseSchema,
        },
      },
    },
    (request) => requireHostProjectSession(request, options),
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/workspace`,
    {
      schema: {
        response: {
          200: WorkspaceResponseSchema,
        },
      },
    },
    async (request) => {
      requireHostProjectSession(request, options);
      return await resolveWorkspaceProjection(options);
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/workspace/project-display-name`,
    {
      schema: {
        body: UpdateProjectDisplayNameBodySchema,
        response: {
          200: UpdateProjectDisplayNameResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<UpdateProjectDisplayNamePayload>;
      }>,
    ): UpdateProjectDisplayNameResponse => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const payload = requireValidProjectDisplayNamePayload(request.body.payload);
      const execution = executeIdempotentCommand<
        UpdateProjectDisplayNameDisposition,
        UpdateProjectDisplayNameResult
      >({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "workspace.update_project_display_name",
        target_ref: `project:${options.project.project_id}`,
        payload,
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: () => updateProjectDisplayName(options, payload),
      });
      const invalidates = projectMetadataInvalidates();
      const response: UpdateProjectDisplayNameResponse = {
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
            message: "Project display name changed.",
          },
          invalidates,
        });
      }

      return response;
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/workspace/project-description`,
    {
      schema: {
        body: UpdateProjectDescriptionBodySchema,
        response: {
          200: UpdateProjectDescriptionResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<UpdateProjectDescriptionPayload>;
      }>,
    ): UpdateProjectDescriptionResponse => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const payload = requireValidProjectDescriptionPayload(request.body.payload);
      const execution = executeIdempotentCommand<
        UpdateProjectDescriptionDisposition,
        UpdateProjectDescriptionResult
      >({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "workspace.update_project_description",
        target_ref: `project:${options.project.project_id}`,
        payload,
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: () => updateProjectDescription(options, payload),
      });
      const invalidates = projectMetadataInvalidates();
      const response: UpdateProjectDescriptionResponse = {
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
            message: "Project description changed.",
          },
          invalidates,
        });
      }

      return response;
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/bootstrap`,
    {
      schema: {
        response: {
          200: BootstrapResponseSchema,
        },
      },
    },
    async (request) => {
      const session = requireHostProjectSession(request, options);
      const providerConfig = options.getProviderConfig?.() ?? { status: "not_configured" };
      const now = options.now ?? (() => new Date());

      return {
        generated_at: now().toISOString(),
        event_cursor: options.getCurrentEventCursor?.() ?? workspaceEvents.currentEventCursor(),
        workspace: await resolveWorkspaceProjection(options),
        session,
        provider_config: providerConfig,
        snapshots: buildBootstrapSnapshots(options, now, session),
      };
    },
  );
}
