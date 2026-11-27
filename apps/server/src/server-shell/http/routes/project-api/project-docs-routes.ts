import type { FastifyInstance, FastifyRequest } from "fastify";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  ContextSyncBodySchema,
  ContextSyncResponseSchema,
  GetProjectDocRequestSchema,
  GetProjectDocResponseSchema,
  GetProjectDocsResponseSchema,
  InitializeProjectDocsBodySchema,
  InitializeProjectDocsResponseSchema,
  ProjectDocParamsSchema,
  type CommandEnvelope,
  type ContextSyncDisposition,
  type ContextSyncPayload,
  type ContextSyncResponse,
  type ContextSyncResult,
  type GetProjectDocRequest,
  type GetProjectDocResponse,
  type GetProjectDocsResponse,
  type InitializeProjectDocsDisposition,
  type InitializeProjectDocsPayload,
  type InitializeProjectDocsResponse,
  type InitializeProjectDocsResult,
  type ProjectDocParams,
  type QueryInvalidateEventPayload,
} from "@tutti/shared/schemas/api";

import { projectDocPath, projectDocSummaryFromFile } from "../../../../project-docs/context.js";
import {
  WorkspaceOpsError,
  initializeProjectDocs,
  readViewerFile,
} from "../../../../workspace-ops/index.js";
import { executeIdempotentCommand } from "../../../command-idempotency/index.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { HostProjectNotFoundError } from "./errors.js";
import {
  initializeProjectDocsCreatedPaths,
  projectDocsChangedInvalidates,
  projectDocsProcedureInvalidates,
  readProjectDocsResponse,
} from "./project-docs-helpers.js";
import {
  requireControlPlane,
  requireHostProjectSession,
  requireProjectStore,
  requireWorkspaceRoot,
} from "./session-requirements.js";
import type { HostProjectApiRouteOptions } from "./types.js";

export function registerProjectDocsRoutes(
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
    `${HOST_PROJECT_API_BASE_PATH}/viewer/project-docs`,
    {
      schema: {
        response: {
          200: GetProjectDocsResponseSchema,
        },
      },
    },
    (request): GetProjectDocsResponse => {
      requireHostProjectSession(request, options);
      return readProjectDocsResponse({
        workspaceRoot: requireWorkspaceRoot(options),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/viewer/project-docs/:doc_key`,
    {
      schema: {
        params: ProjectDocParamsSchema,
        querystring: GetProjectDocRequestSchema,
        response: {
          200: GetProjectDocResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Params: ProjectDocParams;
        Querystring: GetProjectDocRequest;
      }>,
    ): GetProjectDocResponse => {
      requireHostProjectSession(request, options);
      const workspaceRoot = requireWorkspaceRoot(options);
      const path = projectDocPath(request.params.doc_key);
      try {
        const file = readViewerFile({
          workspaceRoot,
          path,
          ...(request.query.max_bytes === undefined ? {} : { maxBytes: request.query.max_bytes }),
          ...(options.now === undefined ? {} : { now: options.now }),
        });

        return {
          snapshot: file.snapshot,
          doc: projectDocSummaryFromFile(request.params.doc_key, file),
          content: file.content,
        };
      } catch (error) {
        if (error instanceof WorkspaceOpsError && error.code === "not_found") {
          throw new HostProjectNotFoundError("Project doc was not found");
        }

        throw error;
      }
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/viewer/project-docs/init`,
    {
      schema: {
        body: InitializeProjectDocsBodySchema,
        response: {
          200: InitializeProjectDocsResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<InitializeProjectDocsPayload>;
      }>,
    ): InitializeProjectDocsResponse => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const execution = executeIdempotentCommand<
        InitializeProjectDocsDisposition,
        InitializeProjectDocsResult
      >({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "project_docs.init",
        target_ref: "project_docs:baseline_context",
        payload: request.body.payload,
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: () => {
          const workspaceRoot = requireWorkspaceRoot(options);
          const initialized = initializeProjectDocs({
            workspaceRoot,
            projectName: options.project.display_name,
            ...(options.now === undefined ? {} : { now: options.now }),
          });
          const docs = readProjectDocsResponse({
            workspaceRoot,
            ...(options.now === undefined ? {} : { now: options.now }),
          });

          return {
            disposition:
              initialized.created_paths.length === 0
                ? { kind: "already_initialized" as const }
                : { kind: "created" as const },
            result: {
              docs: docs.docs,
              created_paths: initialized.created_paths,
              ...(initialized.commit_oid === undefined
                ? {}
                : { commit_oid: initialized.commit_oid }),
            },
          };
        },
      });
      const response: InitializeProjectDocsResponse = {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates: projectDocsChangedInvalidates(),
      };
      if (execution.result !== undefined) {
        response.result = execution.result;
      }
      const createdPaths = initializeProjectDocsCreatedPaths(execution.result);
      if (!execution.replayed && createdPaths.length !== 0) {
        workspaceEvents.publish<QueryInvalidateEventPayload>({
          event_type: "query.invalidate",
          payload: {
            reason: "viewer_changed",
            message: "Project docs changed.",
          },
          invalidates: projectDocsChangedInvalidates(),
        });
      }

      return response;
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/viewer/project-docs/context-sync`,
    {
      schema: {
        body: ContextSyncBodySchema,
        response: {
          200: ContextSyncResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<ContextSyncPayload>;
      }>,
    ): ContextSyncResponse => {
      requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const execution = executeIdempotentCommand<ContextSyncDisposition, ContextSyncResult>({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "project_docs.context_sync",
        target_ref: "project_docs:baseline_context",
        payload: request.body.payload,
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: () => requireControlPlane(options).startContextSyncAnalysis(),
      });
      const response: ContextSyncResponse = {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates: projectDocsProcedureInvalidates(),
      };
      if (execution.result !== undefined) {
        response.result = execution.result;
      }

      return response;
    },
  );
}
