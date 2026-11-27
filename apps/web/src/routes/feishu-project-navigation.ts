import type { RelayProjectRef } from "@tutti/shared/ids";
import type { EmbeddedProjectTab } from "@tutti/ui";

const key = (project: RelayProjectRef) => `tenso.feishu.last-tab:${project}`;
const tab = (value: string | null): EmbeddedProjectTab | undefined =>
  value === "project" || value === "work" || value === "artifacts" || value === "timeline"
    ? value
    : undefined;

export function rememberFeishuProjectTab(project: RelayProjectRef, value: EmbeddedProjectTab) {
  try {
    sessionStorage.setItem(key(project), value);
  } catch {
    /* Navigation also works without storage. */
  }
  const url = new URL(window.location.href);
  url.searchParams.set("view", value);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

export function materialAccessReturnTab(
  project: RelayProjectRef,
  search: string,
): EmbeddedProjectTab {
  const values = new URLSearchParams(search).getAll("view");
  if (values.length === 1 && tab(values[0]!)) return tab(values[0]!)!;
  try {
    return tab(sessionStorage.getItem(key(project))) ?? "project";
  } catch {
    return "project";
  }
}

// Construct a local project route, never follow a supplied return URL or OAuth fragment.
export function feishuProjectReturnPath(
  project: RelayProjectRef,
  value: EmbeddedProjectTab = "project",
) {
  return `/feishu?${new URLSearchParams({ project, view: value })}`;
}
