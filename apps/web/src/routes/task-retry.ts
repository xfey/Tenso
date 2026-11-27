import { useUiText } from "@tutti/ui";
import { useFailureLocale } from "@tutti/ui";
import { commandFailureNotice } from "./command-failure.js";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import type { HostProjectApiClient } from "@tutti/api-client";
import type { QueryInvalidationHint } from "@tutti/shared/schemas/api";
import type { RelayProjectRef } from "@tutti/shared/ids";
import type { TaskRetryActionState } from "@tutti/ui";

import { useNotify } from "../notifications.js";
import { invalidateHostQueries } from "./shared.js";

type RetryTarget = {
  taskId: string;
  runResultId: string;
};

export function useTaskRetry(input: {
  hostClient: Pick<HostProjectApiClient, "retryTask">;
  relayProjectRef: RelayProjectRef;
  invalidate?: (invalidates: QueryInvalidationHint[] | undefined) => void;
}) {
  const t = useUiText();

  const queryClient = useQueryClient();
  const notifications = useNotify();
  const zh = useFailureLocale() === "zh-Hans";
  const pending = useRef(false);
  const mutation = useMutation({
    mutationFn: (target: RetryTarget) =>
      input.hostClient.retryTask(target.taskId, {
        expected_latest_run_result_id: target.runResultId,
      }),
    onMutate: () =>
      notifications.notify({
        tone: "loading",
        title: zh ? "正在重试任务" : t("Retrying task"),
      }),
    onSuccess: (response, _target, noticeId) => {
      if (input.invalidate) input.invalidate(response.invalidates);
      else invalidateHostQueries(queryClient, input.relayProjectRef, response.invalidates);
      if (response.disposition.kind === "accepted") {
        notifications.update(noticeId, {
          tone: "success",
          title: zh ? "已开始重试任务" : t("Task retry started"),
        });
        return;
      }
      if (
        response.disposition.kind === "already_running" ||
        response.disposition.kind === "retry_already_started"
      ) {
        notifications.update(noticeId, {
          tone: "info",
          title: zh ? "任务已经开始重试" : t("Task retry already started"),
        });
        return;
      }
      notifications.update(noticeId, {
        tone: "warning",
        title: zh ? "暂时无法重试" : t("Task retry unavailable"),
        message:
          response.disposition.kind === "latest_run_result_changed"
            ? zh
              ? "任务结果已更新，请先查看最新结果。"
              : t("The task result changed. Review the latest result before retrying.")
            : response.disposition.kind === "retry_requires_resolution"
              ? zh
                ? "需要先解决失败原因，再继续处理。"
                : t("This failure needs to be resolved before it can be retried safely.")
              : zh
                ? "任务的当前状态不支持重试，请查看最新进度。"
                : t("The task cannot be retried in its current state."),
      });
    },
    onError: (error, _target, noticeId) => {
      // A lost POST response may follow an accepted Retry. Read existing state, never resubmit.
      if (input.invalidate) input.invalidate([{ kind: "all" }]);
      else invalidateHostQueries(queryClient, input.relayProjectRef, [{ kind: "all" }]);
      notifications.update(noticeId, {
        tone: "warning",
        ...commandFailureNotice(error, zh ? "zh-Hans" : "en", t),
      });
    },
    onSettled: () => {
      pending.current = false;
    },
  });

  return {
    retry: (taskId: string, runResultId: string) => {
      if (pending.current) return;
      pending.current = true;
      mutation.mutate({ taskId, runResultId });
    },
    stateFor: (
      taskId: string,
      runResultId: string,
      canonical: "retryable" | "retried" | undefined,
    ): TaskRetryActionState | undefined =>
      mutation.isPending &&
      mutation.variables?.taskId === taskId &&
      mutation.variables.runResultId === runResultId
        ? "retrying"
        : canonical,
  };
}
