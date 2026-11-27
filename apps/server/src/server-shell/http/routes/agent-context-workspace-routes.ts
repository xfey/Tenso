import type { FastifyInstance, FastifyRequest } from "fastify";
import type { TaskId } from "@tutti/shared/ids";

import {
  readScratchpadProjection,
  readTaskDetailProjection,
  readTaskRunResultsPage,
  readWorklistProjection,
} from "../../../collaboration-state/index.js";
import { authorizeAgentContextRequest } from "./agent-context-auth.js";
import { AgentContextBadRequestError } from "./agent-context-errors.js";
import {
  boundedLimit,
  pageByOffset,
  queryString,
  truncateArray,
  truncateText,
} from "./agent-context-query.js";
import {
  AGENT_CONTEXT_BASE_PATH,
  SCRATCHPAD_ARRAY_ITEM_MAX_CHARS,
  SCRATCHPAD_ARRAY_MAX_ITEMS,
  SCRATCHPAD_BACKGROUND_MAX_CHARS,
  SCRATCHPAD_TOPIC_MAX_CHARS,
  TASK_CONTRACT_ITEM_MAX_CHARS,
  TASK_RESULT_SUMMARY_MAX_CHARS,
  WORKLIST_LIMIT_DEFAULT,
  WORKLIST_LIMIT_MAX,
  WORKLIST_SUMMARY_MAX_CHARS,
  WORKLIST_TITLE_MAX_CHARS,
  type AgentContextRouteOptions,
  requireProjectStore,
} from "./agent-context-shared.js";

export function registerAgentContextWorkspaceRoutes(
  app: FastifyInstance,
  options: AgentContextRouteOptions,
): void {
  app.get(`${AGENT_CONTEXT_BASE_PATH}/scratchpad`, (request) => {
    authorizeAgentContextRequest(request, options, "scratchpad:read");
    const scratchpad = readScratchpadProjection(requireProjectStore(options).db);
    const topic = truncateText(scratchpad.topic, SCRATCHPAD_TOPIC_MAX_CHARS);
    const background = truncateText(
      scratchpad.background_summary,
      SCRATCHPAD_BACKGROUND_MAX_CHARS,
    );
    const consensus = truncateArray(
      scratchpad.current_consensus,
      SCRATCHPAD_ARRAY_MAX_ITEMS,
      SCRATCHPAD_ARRAY_ITEM_MAX_CHARS,
    );
    const questions = truncateArray(
      scratchpad.open_questions,
      SCRATCHPAD_ARRAY_MAX_ITEMS,
      SCRATCHPAD_ARRAY_ITEM_MAX_CHARS,
    );
    const taskChanges = truncateArray(
      scratchpad.task_changes,
      SCRATCHPAD_ARRAY_MAX_ITEMS,
      SCRATCHPAD_ARRAY_ITEM_MAX_CHARS,
    );

    return {
      state: scratchpad.state,
      ...(scratchpad.updated_at === undefined ? {} : { updated_at: scratchpad.updated_at }),
      topic: topic.text,
      topic_truncated: topic.truncated,
      background_summary: background.text,
      background_summary_truncated: background.truncated,
      current_consensus: consensus.items,
      current_consensus_truncated: consensus.truncated,
      open_questions: questions.items,
      open_questions_truncated: questions.truncated,
      task_changes: taskChanges.items,
      task_changes_truncated: taskChanges.truncated,
    };
  });

  app.get(
    `${AGENT_CONTEXT_BASE_PATH}/worklist`,
    (
      request: FastifyRequest<{
        Querystring: Record<string, unknown>;
      }>,
    ) => {
      authorizeAgentContextRequest(request, options, "worklist:read");
      const query = request.query;
      const limit = boundedLimit(query.limit, {
        default: WORKLIST_LIMIT_DEFAULT,
        max: WORKLIST_LIMIT_MAX,
      });
      const worklist = readWorklistProjection(requireProjectStore(options).db);
      const items = worklist.modules.flatMap((moduleEntry) =>
        moduleEntry.tasks.map((task) => {
          const title = truncateText(task.title, WORKLIST_TITLE_MAX_CHARS);
          const summary = truncateText(task.summary, WORKLIST_SUMMARY_MAX_CHARS);
          const moduleSummary = truncateText(
            moduleEntry.module.summary,
            WORKLIST_SUMMARY_MAX_CHARS,
          );
          return {
            module: {
              module_id: moduleEntry.module.id,
              name: moduleEntry.module.name,
              ...(moduleEntry.module.summary === undefined
                ? {}
                : {
                    summary: moduleSummary.text,
                    summary_truncated: moduleSummary.truncated,
                  }),
            },
            task: {
              task_id: task.id,
              title: title.text,
              title_truncated: title.truncated,
              status: task.status,
              summary: summary.text,
              summary_truncated: summary.truncated,
              updated_at: task.updated_at,
            },
          };
        }),
      );

      const cursor = queryString(query.cursor);
      return pageByOffset(items, {
        endpoint: "worklist",
        ...(cursor === undefined ? {} : { cursor }),
        limit,
      });
    },
  );

  app.get(
    `${AGENT_CONTEXT_BASE_PATH}/tasks/:taskId`,
    (
      request: FastifyRequest<{
        Params: { taskId: string };
      }>,
    ) => {
      authorizeAgentContextRequest(request, options, "task:read");
      const taskId = request.params.taskId as TaskId;
      const detail = readTaskDetailProjection(requireProjectStore(options).db, taskId);
      if (detail === null) {
        throw new AgentContextBadRequestError("Task was not found");
      }
      const worklist = readWorklistProjection(requireProjectStore(options).db);
      const module = worklist.modules.find((entry) => entry.module.id === detail.task.module_id);
      const title = truncateText(detail.task.title, WORKLIST_TITLE_MAX_CHARS);
      const moduleSummary = truncateText(module?.module.summary, WORKLIST_SUMMARY_MAX_CHARS);
      const contract = detail.detail.contract;
      const goal = truncateText(contract.goal, TASK_CONTRACT_ITEM_MAX_CHARS);
      const scope = truncateArray(contract.scope, 100, TASK_CONTRACT_ITEM_MAX_CHARS);
      const latestResultSummary = truncateText(
        detail.detail.result.summary,
        TASK_RESULT_SUMMARY_MAX_CHARS,
      );
      const latestRunPage = readTaskRunResultsPage(requireProjectStore(options).db, taskId, {
        limit: 1,
      });
      const latestRun = latestRunPage?.items[0];

      return {
        task_id: detail.task.id,
        title: title.text,
        title_truncated: title.truncated,
        status: detail.task.status,
        module: {
          module_id: detail.task.module_id,
          name: module?.module.name ?? "Unassigned",
          ...(module?.module.summary === undefined
            ? {}
            : {
                summary: moduleSummary.text,
                summary_truncated: moduleSummary.truncated,
              }),
        },
        contract: {
          goal: goal.text,
          goal_truncated: goal.truncated,
          scope: scope.items,
          scope_truncated: scope.truncated,
        },
        ...(detail.detail.result.summary === undefined && latestRun === undefined
          ? {}
          : {
              latest_result: {
                conclusion:
                  detail.detail.result.result_kind ?? latestRun?.result_kind ?? "unknown",
                summary:
                  detail.detail.result.summary === undefined
                    ? truncateText(latestRun?.summary, TASK_RESULT_SUMMARY_MAX_CHARS).text
                    : latestResultSummary.text,
                summary_truncated:
                  detail.detail.result.summary === undefined
                    ? truncateText(latestRun?.summary, TASK_RESULT_SUMMARY_MAX_CHARS).truncated
                    : latestResultSummary.truncated,
                ...(latestRun?.created_at === undefined
                  ? {}
                  : { completed_at: latestRun.created_at }),
              },
            }),
      };
    },
  );
}
