import { useUiText } from "@tutti/ui";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { useFailureLocale } from "@tutti/ui";
import { failurePresentation, type FailureLocale } from "@tutti/shared/utils";
import { useQueries } from "@tanstack/react-query";
import { TuttiApiError, type MessageProjection } from "@tutti/api-client";
import type { ChatRequestStatus } from "@tutti/shared/schemas/api";

/** Bounded observation of visible human messages. The Host decides which are questions. */
export function useChatRequestObservation(input: {
  enabled: boolean;
  key: readonly string[];
  messages: MessageProjection[];
  read: (messageId: string, signal: AbortSignal) => Promise<ChatRequestStatus>;
}): Record<string, string> {
  const t = useUiText();

  const locale = useFailureLocale();
  const ids = input.enabled
    ? input.messages
        .filter(
          (message) => message.author.kind === "human" && message.message_kind === "user_text",
        )
        .slice(-8)
        .map((message) => message.id)
    : [];
  const queries = useQueries({
    queries: ids.map((id) => ({
      queryKey: [...input.key, "chat-request", id],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        try {
          return await input.read(id, signal);
        } catch (error) {
          if (error instanceof TuttiApiError && error.statusCode === 404) return null;
          throw error;
        }
      },
      retry: false,
      refetchIntervalInBackground: false,
      refetchInterval: (query: {
        state: { error: unknown; data: ChatRequestStatus | null | undefined };
      }) =>
        query.state.error
          ? 15_000
          : query.state.data?.status === "queued" || query.state.data?.status === "running"
            ? 1_500
            : (false as const),
      structuralSharing: (previous: unknown, next: unknown) => {
        const old = previous as ChatRequestStatus | null | undefined;
        const current = next as ChatRequestStatus | null;
        return old &&
          current &&
          old.operation.ref === current.operation.ref &&
          old.revision > current.revision
          ? old
          : next;
      },
    })),
  });
  return Object.fromEntries(
    queries.flatMap((query, index) => {
      const label = chatRequestLabel(
        query.data,
        query.isError || query.fetchStatus === "paused",
        locale,
        t,
      );
      return label === undefined ? [] : [[ids[index]!, label]];
    }),
  );
}

export function chatRequestLabel(
  request: ChatRequestStatus | null | undefined,
  stale: boolean,
  locale: FailureLocale = "en",
  t: UiTranslator = englishText,
): string | undefined {
  const zh = locale === "zh-Hans";
  if (!request) return undefined;
  if (stale && (request.status === "running" || request.status === "queued"))
    return zh ? "正在重新连接，回答进度尚未确认" : t("Answer status reconnecting");
  if (request.status === "queued") return zh ? "回答排队中" : t("Answer queued");
  if (request.status === "running")
    return request.phase === "workspace_wait"
      ? zh
        ? "等待工作区就绪"
        : t("Waiting for workspace")
      : zh
        ? "正在准备回答"
        : t("Preparing answer");
  if (request.status === "succeeded") return zh ? "已回答" : t("Answered");
  return failurePresentation({ code: request.failure.code, context: "chat", locale }).description;
}
