import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { GetCompletedResultResponse } from "@tutti/shared/schemas/api";
import type { HostProjectApiClient } from "@tutti/api-client";
import { HOST_PROJECTION_STALE_TIME_MS } from "./shared.js";
import { useUiText, type ArtifactFilesViewProps } from "@tutti/ui";

export function useCompletedResult(
  client: Pick<
    HostProjectApiClient,
    | "getCompletedResult"
    | "completedResultFileUrl"
    | "prepareCompletedResultDownload"
    | "getCompletedResultDownload"
    | "completedResultDownloadUrl"
  >,
  project: string,
  enabled: boolean,
  resultId?: string,
  selectedPath?: string,
  queryScope = "host",
  previewEnabled = true,
) {
  const t = useUiText();
  const query = useInfiniteQuery({
    initialPageParam: undefined as { cursor: string; resultId: string } | undefined,
    getNextPageParam: (page: GetCompletedResultResponse) =>
      page.result?.next_cursor
        ? { cursor: page.result.next_cursor, resultId: page.result.id }
        : undefined,
    queryKey: [queryScope, project, "completed-result", resultId ?? "latest"],
    queryFn: ({ pageParam }) =>
      client.getCompletedResult(
        pageParam?.resultId ?? resultId,
        pageParam ? { cursor: pageParam.cursor } : {},
      ),
    enabled,
    staleTime: HOST_PROJECTION_STALE_TIME_MS,
    retry: false,
  });
  const first = query.data?.pages[0]?.result;
  const result = first
    ? {
        ...first,
        files: query.data!.pages.flatMap((page) =>
          page.result?.id === first.id ? page.result.files : [],
        ),
        files_truncated: query.hasNextPage,
      }
    : null;
  const effectivePath = selectedPath ?? result?.files[0]?.path;
  const selected = result?.files.find((file) => file.path === effectivePath);
  const previewKey = JSON.stringify([queryScope, project, result?.id, selected?.path]);
  const [loadedPreview, setLoadedPreview] = useState<{
    key: string;
    value: ArtifactFilesViewProps["preview"];
  }>();
  const preview =
    enabled && previewEnabled && loadedPreview?.key === previewKey
      ? loadedPreview.value
      : undefined;
  useEffect(() => {
    const setPreview = (value: ArtifactFilesViewProps["preview"]) =>
      setLoadedPreview({ key: previewKey, value });
    setPreview(undefined);
    if (
      !enabled ||
      !previewEnabled ||
      !result?.snapshot_available ||
      !selected ||
      selected.preview === "none"
    )
      return;
    const controller = new AbortController();
    let imageUrl: string | undefined;
    setPreview({ loading: true });
    void fetch(client.completedResultFileUrl({ result_id: result.id, path: selected.path }), {
      credentials: "include",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("result_unavailable");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        if (selected.preview === "image") {
          imageUrl = URL.createObjectURL(blob);
          setPreview({ imageUrl });
        } else {
          const text = await blob.text();
          if (!controller.signal.aborted) setPreview({ text });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setPreview({
            error: t("The file could not be loaded. Check the project connection and try again."),
          });
      });
    return () => {
      controller.abort();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [
    client,
    enabled,
    previewEnabled,
    previewKey,
    result?.id,
    result?.snapshot_available,
    selected?.path,
    selected?.preview,
    t,
  ]);
  const activeDownload = useRef<AbortController | undefined>(undefined);
  const [downloadPending, setDownloadPending] = useState(false);
  const [downloadError, setDownloadError] = useState<string>();
  useEffect(() => {
    activeDownload.current?.abort();
    activeDownload.current = undefined;
    setDownloadPending(false);
    setDownloadError(undefined);
    return () => activeDownload.current?.abort();
  }, [previewKey, enabled]);
  const download = async (path: string) => {
    if (!result || activeDownload.current) return;
    const controller = new AbortController();
    activeDownload.current = controller;
    setDownloadPending(true);
    setDownloadError(undefined);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(31 * 60_000)]);
    const request = { result_id: result.id, path };
    try {
      let status = await client.prepareCompletedResultDownload(request, signal);
      let polls = 0;
      while (status.status === "preparing") {
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          };
          const timer = setTimeout(
            () => {
              signal.removeEventListener("abort", abort);
              resolve();
            },
            polls++ < 5 ? 1000 : 3000,
          );
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
        });
        // Status reads can be retried safely; never repeat file generation or task execution.
        for (let attempt = 0; ; attempt++) {
          try {
            status = await client.getCompletedResultDownload(request, signal);
            break;
          } catch (error) {
            if (signal.aborted || attempt >= 2) throw error;
          }
        }
      }
      if (status.status !== "ready" || signal.aborted) throw new Error("download_unavailable");
      const link = document.createElement("a");
      link.href = client.completedResultDownloadUrl(request);
      link.download = result.files.find((file) => file.path === path)?.name ?? "download";
      link.referrerPolicy = "no-referrer";
      document.body.append(link);
      link.click();
      link.remove();
    } catch {
      if (!controller.signal.aborted)
        setDownloadError(t("The download could not be prepared. Try again."));
    } finally {
      if (activeDownload.current === controller) {
        activeDownload.current = undefined;
        setDownloadPending(false);
      }
    }
  };
  const view: Omit<ArtifactFilesViewProps, "onSelect"> = {
    ...(result?.download_delivery === "r2"
      ? {
          onDownload: (path) => {
            void download(path);
          },
          downloadPending,
        }
      : {}),
    ...(downloadError ? { downloadError } : {}),
    ...(query.hasNextPage
      ? {
          onLoadMore: () => {
            void query.fetchNextPage();
          },
        }
      : {}),
    loadingMore: query.isFetchingNextPage,
    loadMoreFailed: query.isFetchNextPageError,
    result,
    loading: query.isLoading,
    ...(query.error && !result
      ? {
          error: t(
            "The completed result could not be loaded. Check the project connection and try again.",
          ),
        }
      : {}),
    onRetry: () => {
      void query.refetch();
    },
    fileUrl: (path) => client.completedResultFileUrl({ result_id: result!.id, path }),
    ...(effectivePath ? { selectedPath: effectivePath } : {}),
    ...(preview ? { preview } : {}),
  };
  return { query, result, preview, view };
}
