import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { relayProjectRefFromRouteSegment, type RelayProjectRef } from "@tutti/shared/ids";

export type AppRoute =
  | { kind: "home" }
  | { kind: "project_center"; panel?: "credits" | "account" | "settings" }
  | { kind: "project_open"; relayProjectRef: RelayProjectRef }
  | { kind: "local_console" }
  | { kind: "local_console_account_gate" }
  | { kind: "managed_project_consent" }
  | { kind: "managed_account" }
  | { kind: "setup" }
  | { kind: "join"; joinToken: string }
  | { kind: "feishu_project"; relayProjectRef: RelayProjectRef }
  | { kind: "feishu_group_setup" }
  | { kind: "feishu_connection"; entryRef: string | null }
  | { kind: "legacy_feishu_project"; relayProjectRef: RelayProjectRef }
  | { kind: "workspace"; relayProjectRef: RelayProjectRef }
  | { kind: "worklist"; relayProjectRef: RelayProjectRef }
  | { kind: "references"; relayProjectRef: RelayProjectRef }
  | { kind: "artifacts"; relayProjectRef: RelayProjectRef }
  | { kind: "skills"; relayProjectRef: RelayProjectRef }
  | { kind: "timeline"; relayProjectRef: RelayProjectRef }
  | { kind: "settings"; relayProjectRef: RelayProjectRef };

function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function routeRelayProjectRef(value: string): RelayProjectRef | null {
  return relayProjectRefFromRouteSegment(decodePathSegment(value));
}

export function parseAppRoute(pathname: string, search = ""): AppRoute {
  if (/^\/$/u.test(pathname)) {
    return { kind: "home" };
  }

  if (/^\/console\/?$/u.test(pathname)) {
    return { kind: "local_console" };
  }
  if (/^\/account\/local-console\/?$/u.test(pathname)) {
    return { kind: "local_console_account_gate" };
  }
  if (pathname === "/account/managed-project") return { kind: "managed_project_consent" };
  if (pathname === "/account") return { kind: "managed_account" };
  if (/^\/setup\/?$/u.test(pathname)) {
    return { kind: "setup" };
  }

  if (/^\/feishu\/?$/u.test(pathname)) {
    const query = new URLSearchParams(search);
    if (query.getAll("setup").length === 1 && query.get("setup") === "group" && [...query.keys()].every((key) => key === "setup"))
      return { kind: "feishu_group_setup" };
    if (query.has("entry")) {
      const entries = query.getAll("entry");
      const browserJumps = query.getAll("lk_jump_to_browser");
      const valid =
        entries.length === 1 &&
        /^fe_entry_[a-f0-9]{32}$/u.test(entries[0]!) &&
        (browserJumps.length === 0 || (browserJumps.length === 1 && browserJumps[0] === "true")) &&
        [...query.keys()].every((key) => key === "entry" || key === "lk_jump_to_browser");
      return { kind: "feishu_connection", entryRef: valid ? entries[0]! : null };
    }
    const requestedProject = new URLSearchParams(search).get("project");
    if (requestedProject !== null) {
      const relayProjectRef = routeRelayProjectRef(requestedProject);
      if (relayProjectRef !== null) {
        return { kind: "feishu_project", relayProjectRef };
      }
    }
    return { kind: "project_center" };
  }

  if (/^\/projects\/?$/u.test(pathname)) {
    const requestedProject = new URLSearchParams(search).get("open");
    if (requestedProject !== null) {
      const relayProjectRef = routeRelayProjectRef(requestedProject);
      if (relayProjectRef !== null) {
        return { kind: "project_open", relayProjectRef };
      }
    }
    const panels = new URLSearchParams(search).getAll("panel");
    const panel = panels.length === 1 ? panels[0] : null;
    return panel === "credits" || panel === "account" || panel === "settings"
      ? { kind: "project_center", panel }
      : { kind: "project_center" };
  }

  const joinMatch = /^\/join\/([^/]+)\/?$/u.exec(pathname);
  if (joinMatch?.[1] !== undefined) {
    return {
      kind: "join",
      joinToken: decodePathSegment(joinMatch[1]),
    };
  }

  const feishuProjectMatch = /^\/feishu\/projects\/([^/]+)\/?$/u.exec(pathname);
  if (feishuProjectMatch?.[1] !== undefined) {
    const relayProjectRef = routeRelayProjectRef(feishuProjectMatch[1]);
    return relayProjectRef === null
      ? { kind: "project_center" }
      : { kind: "legacy_feishu_project", relayProjectRef };
  }

  const workspaceMatch = /^\/projects\/([^/]+)\/workspace\/?$/u.exec(pathname);
  if (workspaceMatch?.[1] !== undefined) {
    const relayProjectRef = routeRelayProjectRef(workspaceMatch[1]);
    if (relayProjectRef === null) {
      return { kind: "project_center" };
    }

    return {
      kind: "workspace",
      relayProjectRef,
    };
  }

  const referencesMatch = /^\/projects\/([^/]+)\/references\/?$/u.exec(pathname);
  if (referencesMatch?.[1] !== undefined) {
    const relayProjectRef = routeRelayProjectRef(referencesMatch[1]);
    if (relayProjectRef === null) {
      return { kind: "project_center" };
    }

    return {
      kind: "references",
      relayProjectRef,
    };
  }

  const artifactsMatch = /^\/projects\/([^/]+)\/artifacts\/?$/u.exec(pathname);
  if (artifactsMatch?.[1] !== undefined) {
    const relayProjectRef = routeRelayProjectRef(artifactsMatch[1]);
    if (relayProjectRef === null) {
      return { kind: "project_center" };
    }

    return {
      kind: "artifacts",
      relayProjectRef,
    };
  }

  const worklistMatch = /^\/projects\/([^/]+)\/worklist\/?$/u.exec(pathname);
  if (worklistMatch?.[1] !== undefined) {
    const relayProjectRef = routeRelayProjectRef(worklistMatch[1]);
    if (relayProjectRef === null) {
      return { kind: "project_center" };
    }

    return {
      kind: "worklist",
      relayProjectRef,
    };
  }

  const skillsMatch = /^\/projects\/([^/]+)\/skills\/?$/u.exec(pathname);
  if (skillsMatch?.[1] !== undefined) {
    const relayProjectRef = routeRelayProjectRef(skillsMatch[1]);
    if (relayProjectRef === null) {
      return { kind: "project_center" };
    }

    return {
      kind: "skills",
      relayProjectRef,
    };
  }

  const timelineMatch = /^\/projects\/([^/]+)\/timeline\/?$/u.exec(pathname);
  if (timelineMatch?.[1] !== undefined) {
    const relayProjectRef = routeRelayProjectRef(timelineMatch[1]);
    if (relayProjectRef === null) {
      return { kind: "project_center" };
    }

    return {
      kind: "timeline",
      relayProjectRef,
    };
  }

  const settingsMatch = /^\/projects\/([^/]+)\/settings\/?$/u.exec(pathname);
  if (settingsMatch?.[1] !== undefined) {
    const relayProjectRef = routeRelayProjectRef(settingsMatch[1]);
    if (relayProjectRef === null) {
      return { kind: "project_center" };
    }

    return {
      kind: "settings",
      relayProjectRef,
    };
  }

  return { kind: "project_center" };
}

function titled(value: string): string {
  return `${value} | Tenso`;
}

function normalizedProjectDisplayName(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized === undefined || normalized.length === 0 ? null : normalized;
}

export function routeDocumentTitle(
  route: AppRoute,
  projectDisplayName?: string | null,
  t: UiTranslator = englishText,
): string {
  const projectName = normalizedProjectDisplayName(projectDisplayName);

  switch (route.kind) {
    case "home":
    case "local_console_account_gate":
    case "managed_project_consent":
      return "Tenso";
    case "managed_account":
      return titled(t("Account"));
    case "local_console":
      return titled("Projects");
    case "setup":
      return titled(t("Project Setup"));
    case "join":
      return titled(
        projectName === null ? t("Join a project") : t("Join {0}", { "0": projectName }),
      );
    case "feishu_project":
    case "legacy_feishu_project":
      return titled(projectName ?? t("Feishu project"));
    case "feishu_group_setup":
    case "feishu_connection":
      return titled(t("Connect Tenso"));
    case "workspace":
    case "worklist":
    case "references":
    case "artifacts":
    case "skills":
    case "timeline":
    case "settings":
      return titled(projectName ?? t("Workspace"));
    case "project_center":
    case "project_open":
      return titled("Projects");
  }
}
