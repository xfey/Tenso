import {
  relayProjectRefFromRouteSegment,
  relayProjectRouteSegment,
  type RelayProjectRef,
} from "../ids/index.js";

const pages = new Set([
  "workspace",
  "worklist",
  "artifacts",
  "references",
  "skills",
  "timeline",
  "settings",
]);
const allowed: Record<string, readonly string[]> = {
  workspace: ["message"],
  worklist: ["task", "view"],
  artifacts: ["result", "file", "view"],
  references: ["path"],
  skills: ["view", "skill", "catalog"],
};
// Pure URL-form encoding, shared by Node and Web without a runtime-specific URL dependency.
const encode = (value: string) =>
  encodeURIComponent(value)
    .replace(/[!'()~]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
const queryString = (entries: readonly (readonly [string, string])[]) =>
  entries.map(([key, value]) => `${encode(key)}=${encode(value)}`).join("&");

/** Navigation only: no external redirects, commands, credentials or cross-project targets. */
export function projectOpenTarget(
  project: RelayProjectRef,
  candidate: string | null,
): string | null {
  if (
    !candidate ||
    candidate.length > 2048 ||
    /[\\#]/.test(candidate) ||
    [...candidate].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return null;
  const prefix = `/projects/${relayProjectRouteSegment(project)}/`;
  const candidatePrefix = [prefix, `/projects/${project}/`].find((value) =>
    candidate.startsWith(value),
  );
  if (!candidatePrefix) return null;
  const [path, ...rest] = candidate.split("?");
  const page = path!.slice(candidatePrefix.length);
  if (!pages.has(page)) return null;
  try {
    const parameters = rest
      .join("?")
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const index = pair.indexOf("=");
        const key = index < 0 ? pair : pair.slice(0, index);
        const value = index < 0 ? "" : pair.slice(index + 1);
        return [
          decodeURIComponent(key.replace(/\+/g, " ")),
          decodeURIComponent(value.replace(/\+/g, " ")),
        ] as const;
      });
    const query: [string, string][] = [];
    for (const key of allowed[page] ?? []) {
      const values = parameters.filter(([name]) => name === key);
      if (values.length === 1 && values[0]![1].length <= 1024) query.push([key, values[0]![1]]);
    }
    return prefix + page + (query.length ? `?${queryString(query)}` : "");
  } catch {
    return null;
  }
}

export function projectBrowserHandoff(project: RelayProjectRef, current: string): string {
  const query: [string, string][] = [["open", relayProjectRouteSegment(project)]];
  const target = projectOpenTarget(project, current);
  if (target) query.push(["next", target]);
  return `/projects?${queryString(query)}`;
}

export type DesktopNavigation =
  | { kind: "create"; relayOrigin: string }
  | { kind: "project"; relayOrigin: string; project: RelayProjectRef; next?: string | undefined };

function validRelayOrigin(value: string): boolean {
  const match =
    /^(https:\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)|http:\/\/(localhost|127\.0\.0\.1))(?::([1-9][0-9]{0,4}))?$/.exec(
      value,
    );
  return (
    !!match &&
    (!match[4] ||
      (Number(match[4]) <= 65535 && Number(match[4]) !== (value.startsWith("https:") ? 443 : 80)))
  );
}

/** Decoded query pairs from the platform URL parser. Exact shapes exclude credentials. */
export function parseDesktopNavigation(
  parameters: readonly (readonly [string, string])[],
): DesktopNavigation | null {
  const query = new Map(parameters);
  const relayOrigin = query.get("relay") ?? "";
  if (!validRelayOrigin(relayOrigin) || query.size !== parameters.length) return null;
  if (query.size === 2 && query.get("action") === "create") return { kind: "create", relayOrigin };
  if (![...query.keys()].every((key) => ["relay", "open", "next"].includes(key))) return null;
  const project = relayProjectRefFromRouteSegment(query.get("open") ?? "");
  if (!project) return null;
  const candidate = query.get("next") ?? null;
  const next = projectOpenTarget(project, candidate);
  if (candidate !== null && candidate !== next) return null;
  return { kind: "project", relayOrigin, project, ...(next ? { next } : {}) };
}

export function desktopNavigationHref(navigation: DesktopNavigation): string {
  const query: [string, string][] = [["relay", navigation.relayOrigin]];
  if (navigation.kind === "create") query.push(["action", "create"]);
  else {
    query.push(["open", relayProjectRouteSegment(navigation.project)]);
    const next = projectOpenTarget(navigation.project, navigation.next ?? null);
    if (next) query.push(["next", next]);
  }
  if (`tenso://projects?${queryString(query)}`.length >= 4096) query.pop();
  if (!parseDesktopNavigation(query)) throw new Error("Invalid desktop navigation");
  return `tenso://projects?${queryString(query)}`;
}

export function desktopNavigationPath(navigation: DesktopNavigation): string {
  return navigation.kind === "create"
    ? "/projects?create=1"
    : projectBrowserHandoff(navigation.project, navigation.next ?? "");
}
