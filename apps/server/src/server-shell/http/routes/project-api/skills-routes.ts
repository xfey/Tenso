import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";

import type { IdempotencyKey } from "@tutti/shared/ids";
import {
  DeleteSkillBodySchema,
  DeleteSkillResponseSchema,
  GetSkillResponseSchema,
  GetSkillsResponseSchema,
  ImportSkillZipBodySchema,
  ImportSkillZipResponseSchema,
  type CommandEnvelope,
  type DeleteSkillDisposition,
  type DeleteSkillPayload,
  type DeleteSkillResponse,
  type GetSkillResponse,
  type GetSkillsResponse,
  type ImportSkillZipDisposition,
  type ImportSkillZipPayload,
  type ImportSkillZipResponse,
  type ImportSkillZipResult,
  type QueryInvalidateEventPayload,
} from "@tutti/shared/schemas/api";

import {
  commitUserSkillImport,
  SkillServiceError,
  deleteUserSkill,
  listUserSkills,
  prepareUserSkillZipImport,
  readUserSkill,
} from "../../../../skills/index.js";
import { recordReadNotificationEvent } from "../../../../collaboration-state/index.js";
import {
  decideCommandIdempotencyReplay,
  executeIdempotentCommand,
  readCommandIdempotencyRecord,
} from "../../../command-idempotency/index.js";
import type { WorkspaceEventBus } from "../../workspace-events.js";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { requireHostProjectSession, requireProjectStore } from "./session-requirements.js";
import {
  requireProjectUserSkillsRoot,
  skillsChangedInvalidates,
  withAsyncSkillServiceErrorMapping,
  withSkillServiceErrorMapping,
} from "./skills-helpers.js";
import {
  abortDownloadedStagedUpload,
  cleanupDownloadedStagedUpload,
  downloadStagedUpload,
  type DownloadedStagedUpload,
} from "./staged-uploads.js";
import type { HostProjectApiRouteOptions } from "./types.js";

export function registerSkillRoutes(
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
    `${HOST_PROJECT_API_BASE_PATH}/skills`,
    {
      schema: {
        response: {
          200: GetSkillsResponseSchema,
        },
      },
    },
    (request: FastifyRequest): GetSkillsResponse => {
      const session = requireHostProjectSession(request, options);
      return withSkillServiceErrorMapping(() => ({
        items: listUserSkills(requireProjectUserSkillsRoot(options), {
          mode: session.client_session.transport === "feishu_platform_session" ? "preview" : "full",
        }),
      }));
    },
  );

  app.get(
    `${HOST_PROJECT_API_BASE_PATH}/skills/:skillName`,
    {
      schema: {
        response: {
          200: GetSkillResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Params: { skillName: string };
      }>,
    ): GetSkillResponse => {
      const session = requireHostProjectSession(request, options);
      return withSkillServiceErrorMapping(() => ({
        skill: readUserSkill(requireProjectUserSkillsRoot(options), request.params.skillName, {
          mode: session.client_session.transport === "feishu_platform_session" ? "preview" : "full",
        }),
      }));
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/skills/import`,
    {
      schema: {
        body: ImportSkillZipBodySchema,
        response: {
          200: ImportSkillZipResponseSchema,
        },
      },
    },
    async (
      request: FastifyRequest<{
        Body: CommandEnvelope<ImportSkillZipPayload>;
      }>,
    ): Promise<ImportSkillZipResponse> => {
      const session = requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const commandId = request.body.command_id as IdempotencyKey;
      const command = {
        command_name: "skills.import_zip",
        target_ref: request.body.payload.upload_id,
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
                purpose: "skill_zip",
              })
            : undefined;
        const downloaded = staged;
        const plan =
          downloaded === undefined
            ? undefined
            : await withAsyncSkillServiceErrorMapping(() =>
                prepareUserSkillZipImport({
                  zipBuffer: downloaded.content,
                  fileName: request.body.payload.file_name,
                }),
              );
        const invalidates = skillsChangedInvalidates();
        const execution = executeIdempotentCommand<ImportSkillZipDisposition, ImportSkillZipResult>(
          {
            db: store.db,
            command_id: commandId,
            command_name: command.command_name,
            target_ref: command.target_ref,
            payload: request.body.payload,
            ...(options.now === undefined ? {} : { now: options.now }),
            execute: (tx) =>
              withSkillServiceErrorMapping(() => {
                if (plan === undefined) {
                  throw new Error("Staged skill upload was not downloaded");
                }
                const imported = commitUserSkillImport({
                  userSkillsRoot: requireProjectUserSkillsRoot(options),
                  plan,
                  packageHash: createHash("sha256").update(downloaded!.content).digest("hex"),
                  expectedRevision: request.body.payload.expected_revision ?? null,
                  ...(request.body.payload.expected_name
                    ? { expectedName: request.body.payload.expected_name }
                    : {}),
                  ...(request.body.payload.catalog_id
                    ? { catalogId: request.body.payload.catalog_id }
                    : {}),
                });
                recordReadNotificationEvent(tx, {
                  scope: "skills",
                  source_kind: "skill",
                  source_ref: imported.skill.name,
                  actor: {
                    kind: "human",
                    ref: session.account.account_ref,
                  },
                  occurred_at:
                    imported.skill.updated_at ??
                    (options.now === undefined ? new Date() : options.now()).toISOString(),
                });
                return {
                  disposition: imported.disposition,
                  result: { skill: imported.skill },
                };
              }),
          },
        );
        const response: ImportSkillZipResponse = {
          command_id: execution.command_id,
          disposition: execution.disposition,
          invalidates,
        };
        if (execution.result !== undefined) {
          response.result = execution.result;
        }
        if (!execution.replayed) {
          if (staged !== undefined) {
            await cleanupDownloadedStagedUpload(staged);
            staged = undefined;
          }
          workspaceEvents.publish<QueryInvalidateEventPayload>({
            event_type: "query.invalidate",
            payload: {
              reason: "bulk_state_change",
              message: "Skills changed.",
            },
            invalidates,
          });
        }

        return response;
      } catch (error) {
        if (staged !== undefined) {
          await abortDownloadedStagedUpload(staged);
        }
        throw error;
      }
    },
  );

  app.post(
    `${HOST_PROJECT_API_BASE_PATH}/skills/delete`,
    {
      schema: {
        body: DeleteSkillBodySchema,
        response: {
          200: DeleteSkillResponseSchema,
        },
      },
    },
    (
      request: FastifyRequest<{
        Body: CommandEnvelope<DeleteSkillPayload>;
      }>,
    ): DeleteSkillResponse => {
      const session = requireHostProjectSession(request, options);
      const store = requireProjectStore(options);
      const invalidates = skillsChangedInvalidates();
      const execution = executeIdempotentCommand<DeleteSkillDisposition, undefined>({
        db: store.db,
        command_id: request.body.command_id as IdempotencyKey,
        command_name: "skills.delete",
        target_ref: request.body.payload.skill_name,
        payload: request.body.payload,
        ...(options.now === undefined ? {} : { now: options.now }),
        execute: (tx) =>
          withSkillServiceErrorMapping(() => {
            if (!request.body.payload.expected_revision)
              throw new SkillServiceError(
                "skill_state_changed",
                "Refresh the skill before removing it",
              );
            const disposition = deleteUserSkill(
              requireProjectUserSkillsRoot(options),
              request.body.payload.skill_name,
              request.body.payload.expected_revision,
            );
            if (disposition.kind === "deleted") {
              recordReadNotificationEvent(tx, {
                scope: "skills",
                source_kind: "skill_deleted",
                source_ref: disposition.skill_name,
                actor: {
                  kind: "human",
                  ref: session.account.account_ref,
                },
                occurred_at: (options.now === undefined ? new Date() : options.now()).toISOString(),
              });
            }

            return { disposition };
          }),
      });
      const response: DeleteSkillResponse = {
        command_id: execution.command_id,
        disposition: execution.disposition,
        invalidates,
      };
      if (!execution.replayed) {
        workspaceEvents.publish<QueryInvalidateEventPayload>({
          event_type: "query.invalidate",
          payload: {
            reason: "bulk_state_change",
            message: "Skills changed.",
          },
          invalidates,
        });
      }

      return response;
    },
  );
}
