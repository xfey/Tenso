import type { LocalConsoleProject } from "@tutti/api-client";
import type { ProjectCenterProjectView } from "./project-center.js";

export type StudioProject = {
  key: string;
  title: string;
  surface: "standalone" | "feishu";
  account?: ProjectCenterProjectView;
  local?: LocalConsoleProject;
};

export type StudioScope = "account" | "computer";

/** Separate membership from native management without changing either authority. */
export function groupStudioProjects(rows: StudioProject[], scope: StudioScope, search: string) {
  const query = search.trim().toLocaleLowerCase("en");
  const matches = rows.filter(
    (row) =>
      (scope === "account" ? row.account !== undefined : row.local !== undefined) &&
      row.title.toLocaleLowerCase("en").includes(query),
  );
  const active = (row: StudioProject) =>
    scope === "computer"
      ? !!row.local?.restore_state ||
        row.local?.status === "online" ||
        row.local?.status === "reconnecting"
      : row.account?.hostStatus === "online";
  if (scope === "computer") {
    matches.sort((left, right) => {
      const activity = (row: StudioProject) => Date.parse(row.local?.activity_at ?? "") || 0;
      return (
        activity(right) - activity(left) ||
        left.title.localeCompare(right.title, "en") ||
        left.key.localeCompare(right.key, "en")
      );
    });
  }
  return {
    available: matches.filter(active),
    unavailable: matches.filter((row) => !active(row)),
  };
}

export function mergeStudioProjects(
  account: ProjectCenterProjectView[],
  local: LocalConsoleProject[],
  relayOrigin: string,
): StudioProject[] {
  const visible = local.filter(
    (p) =>
      !p.hidden &&
      p.status !== "invalid" &&
      (p.provider_status === "configured" || p.provider_status === "managed"),
  );
  const accountRows: StudioProject[] = account.map((p) => ({
    key: `account:${p.relayProjectRef}`,
    title: p.displayName,
    surface: p.surface ?? "standalone",
    account: p,
  }));
  const remaining: StudioProject[] = [];
  for (const p of visible) {
    const matches = accountRows.filter(
      (row) =>
        p.relay_origin === relayOrigin &&
        p.relay_project_ref !== undefined &&
        row.account?.relayProjectRef === p.relay_project_ref &&
        row.surface === p.surface_profile.kind,
    );
    const copies = visible.filter(
      (other) =>
        other.relay_origin === p.relay_origin && other.relay_project_ref === p.relay_project_ref,
    );
    if (matches.length === 1 && copies.length === 1) matches[0]!.local = p;
    else
      remaining.push({
        key: `local:${p.project_id}`,
        title: p.display_name,
        surface: p.surface_profile.kind,
        local: p,
      });
  }
  return [...accountRows, ...remaining];
}
