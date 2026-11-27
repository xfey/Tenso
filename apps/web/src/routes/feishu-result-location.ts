import { useState } from "react";

// Display context only; the platform session and Host authorize every read.
export function useFeishuResultLocation() {
  const [location, setLocation] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const results = params.getAll("result");
    return {
      resultId:
        results.length === 0
          ? undefined
          : results.length === 1
            ? results[0] || "invalid"
            : "invalid",
      file: params.get("file") ?? undefined,
      mode: params.get("mode") ?? (params.has("result") ? "result" : undefined),
    };
  });
  return {
    ...location,
    select: (show: boolean, resultId?: string, file?: string) => {
      const next = {
        resultId: show ? (resultId ?? location.resultId) : undefined,
        file,
        mode: show ? "result" : "preview",
      };
      setLocation(next);
      const url = new URL(window.location.href);
      url.searchParams.set("view", "artifacts");
      url.searchParams.set("mode", next.mode);
      for (const [key, value] of [
        ["result", next.resultId],
        ["file", file],
      ] as const) {
        if (value === undefined) url.searchParams.delete(key);
        else url.searchParams.set(key, value);
      }
      window.history.replaceState(
        window.history.state,
        "",
        `${url.pathname}${url.search}${url.hash}`,
      );
    },
  };
}
