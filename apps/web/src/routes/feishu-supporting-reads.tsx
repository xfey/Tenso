import { useUiText } from "@tutti/ui";
import { useQuery } from "@tanstack/react-query";
import { TuttiApiError, type FeishuProjectReadClient } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";

import { mapTimelineView } from "../ui/mappers/workspace-timeline.js";
import {
  FeishuSupportingPageView,
  type SupportingReadView,
} from "../ui/pages/FeishuSupportingPageView.js";
import {
  createFeishuRequestDiagnostics,
  FeishuProjectOpenError,
  feishuProjectDiagnosticView,
  type FeishuProjectDiagnosticStage,
} from "./feishu-diagnostics.js";
import { feishuProjectQueryKeys as keys } from "./feishu-project-events.js";

type ReadRequest = NonNullable<Parameters<FeishuProjectReadClient["getProjectTimeline"]>[0]>;

/** Each actual read has its own correlation ID, including SSE and explicit refreshes. */
function useSupportingRead<T>(
  key: readonly string[],
  stage: FeishuProjectDiagnosticStage,
  enabled: boolean,
  read: (request: ReadRequest) => Promise<T>,
): SupportingReadView<T> {
  const t = useUiText();

  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const diagnostics = createFeishuRequestDiagnostics();
      try {
        return await read({ signal, diagnostics });
      } catch (error) {
        throw new FeishuProjectOpenError(stage, error, diagnostics);
      }
    },
    enabled,
    retry: false,
    staleTime: 30_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
  const cause = query.error instanceof FeishuProjectOpenError ? query.error.cause : query.error;
  // A refusal / deletion is not an offline snapshot. Never keep presenting its cached content.
  const hideCache =
    cause instanceof TuttiApiError && cause.statusCode >= 400 && cause.statusCode < 500;
  return {
    ...(query.data === undefined || hideCache ? {} : { data: query.data }),
    ...(query.error === null
      ? {}
      : { error: feishuProjectDiagnosticView(query.error, createFeishuRequestDiagnostics(), t) }),
    fetching: enabled && query.isFetching,
    onRetry: () => {
      void query.refetch();
    },
  };
}

function mapRead<T, U>(read: SupportingReadView<T>, map: (data: T) => U): SupportingReadView<U> {
  const { data, ...state } = read;
  return { ...state, ...(data === undefined ? {} : { data: map(data) }) };
}

/** Mounted only by the ordinary H5 Project child, never the raw Artifact controller. */
export function FeishuSupportingReads({
  client,
  relayProjectRef,
  onSelectTask,
}: {
  client: FeishuProjectReadClient;
  relayProjectRef: RelayProjectRef;
  onSelectTask: (taskId: string) => void;
}) {
  const t = useUiText();

  const timeline = useSupportingRead(
    keys.timeline(relayProjectRef),
    "project_timeline",
    true,
    (request) => client.getProjectTimeline(request),
  );

  return (
    <FeishuSupportingPageView
      read={mapRead(timeline, (data) =>
        mapTimelineView(
          data,
          {
            onOpenWorklistTask: onSelectTask,
          },
          t,
        ),
      )}
    />
  );
}
