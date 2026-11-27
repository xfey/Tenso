import type { FastifyInstance, FastifyRequest } from "fastify";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  GetReferenceFilesRequestSchema,
  GetReferenceFilesResponseSchema,
  RefreshReferenceSummariesBodySchema,
  RefreshReferenceSummariesResponseSchema,
  UploadReferenceFileBodySchema,
  UploadReferenceFileResponseSchema,
  type CommandEnvelope,
  type GetReferenceFilesRequest,
  type GetReferenceFilesResponse,
  type RefreshReferenceSummariesDisposition,
  type RefreshReferenceSummariesPayload,
  type RefreshReferenceSummariesResponse,
  type RefreshReferenceSummariesResult,
  type UploadReferenceFilePayload,
  type UploadReferenceFileResponse,
} from "@tutti/shared/schemas/api";

import {
  ingestReferenceFile,
  REFERENCE_FILE_INGESTION_COMMAND_NAME,
  REFERENCE_FILE_INGESTION_TARGET_REF,
} from "../../../../collaboration-ingestion/index.js";
import { REFERENCE_DIRECTORY_PATH } from "../../../../workspace-ops/index.js";
import {
  decideCommandIdempotencyReplay,
  executeIdempotentCommand,
  readCommandIdempotencyRecord,
} from "../../../command-idempotency/index.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import {
  readReferenceFilesResponse,
  referenceSummaryProcedureInvalidates,
} from "./reference-files.js";
import {
  requireControlPlane,
  requireHostProjectSession,
  requireHostProjectOwnerSession,
  requireProjectStore,
  requireWorkspaceRoot,
} from "./session-requirements.js";
import {
  abortDownloadedStagedUpload,
  cleanupDownloadedStagedUpload,
  downloadStagedUpload,
  type DownloadedStagedUpload,
} from "./staged-uploads.js";
import type { HostProjectApiRouteOptions } from "./types.js";
import { HostProjectBadRequestError } from "./errors.js";

export function registerReferenceFilesRoutes(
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
    `${HOST_PROJECT_API_BASE_PATH}/references/files`,
    {
      schema: {
        querystring: GetReferenceFilesRequestSchema,
        response: {
          200: GetReferenceFilesResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Querystring: GetReferenceFilesRequest;
      }>,
    ): GetReferenceFilesResponse => {
      requireHostProjectSession(request, options);
      return readReferenceFilesResponse(
        {
          workspaceRoot: requireWorkspaceRoot(options),
          ...(options.now === undefined ? {} : { now: options.now }),
        },
        request.query,
      );
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/references/files`,
    {
      schema: {
        body: UploadReferenceFileBodySchema,
        response: {
          200: UploadReferenceFileResponseSchema,
        },
      },
    },
    async (
      request: FastifyRequest<{
        Body: CommandEnvelope<UploadReferenceFilePayload>;
      }>,
    ): Promise<UploadReferenceFileResponse> => {
      const session = requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const commandId = request.body.command_id as IdempotencyKey;
      const command = {
        command_name: REFERENCE_FILE_INGESTION_COMMAND_NAME,
        target_ref: REFERENCE_FILE_INGESTION_TARGET_REF,
        payload: request.body.payload,
      };
      const replay = decideCommandIdempotencyReplay(
        readCommandIdempotencyRecord(store.db, commandId),
        command,
      );
      let staged: DownloadedStagedUpload | undefined;
      try {
        staged =
          replay.kind === "start"
            ? await downloadStagedUpload({
                routeOptions: options,
                expected: request.body.payload,
                purpose: "reference_file",
              })
            : undefined;
        return await ingestReferenceFile({
          store,
          workspaceRoot: requireWorkspaceRoot(options),
          events: workspaceEvents,
          commandId,
          payload: request.body.payload,
          content: staged?.content,
          author: session.account,
          ...(options.now === undefined ? {} : { now: options.now }),
          afterCommit: async () => {
            if (staged !== undefined) {
              await cleanupDownloadedStagedUpload(staged);
              staged = undefined;
            }
          },
          ...(options.controlPlane === undefined
            ? {}
            : {
                scratchpadSource: {
                  notify: (message) => options.controlPlane?.notifyScratchpadSourceChanged(message),
                },
                referenceSummaries: {
                  start: (paths) => options.controlPlane?.startReferenceSummaryRefresh({ paths }),
                },
              }),
        });
      } catch (error) {
        if (staged !== undefined) {
          await abortDownloadedStagedUpload(staged);
        }
        throw error;
      }
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/references/summaries/refresh`,
    {
      schema: {
        body: RefreshReferenceSummariesBodySchema,
        response: {
          200: RefreshReferenceSummariesResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<RefreshReferenceSummariesPayload>;
      }>,
    ): RefreshReferenceSummariesResponse => {
      if (options.surfaceProfile?.kind === "feishu") {
        requireHostProjectOwnerSession(request, options);
        const paths = request.body.payload.paths;
        if (paths?.length !== 1 || !paths[0]?.startsWith(`${REFERENCE_DIRECTORY_PATH}/`)) {
          throw new HostProjectBadRequestError("Select one project Reference to retry its summary");
        }
      } else {
        requireHostProjectSession(request, options);
      }
      const store = requireProjectStore(options);
      const execution = executeIdempotentCommand<
        RefreshReferenceSummariesDisposition,
        RefreshReferenceSummariesResult
      >({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "references.summaries.refresh",
        target_ref: REFERENCE_DIRECTORY_PATH,
        payload: request.body.payload,
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: () =>
          requireControlPlane(options).startReferenceSummaryRefresh(request.body.payload),
      });
      const response: RefreshReferenceSummariesResponse = {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates: referenceSummaryProcedureInvalidates(),
      };
      if (execution.result !== undefined) {
        response.result = execution.result;
      }

      request.log.info(
        {
          command_id: execution.command_id,
          disposition: execution.disposition.kind,
          activity_ref: execution.result?.activity_ref,
          workflow_ref: execution.result?.workflow_ref,
          target_count: execution.result?.target_count,
        },
        "Reference summary refresh requested",
      );

      return response;
    },
  );
}
