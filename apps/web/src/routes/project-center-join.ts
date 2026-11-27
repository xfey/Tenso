const JOIN_TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,256}$/u;
const URL_CANDIDATE_PATTERN = /https?:\/\/[^\s<>"'`“”‘’]+/giu;
const JOIN_PATH_CANDIDATE_PATTERN =
  /(?:^|[\s("'“‘])((?:\/)?join\/[A-Za-z0-9_-]{8,256})(?=$|[\s?#.,;:!'"”’)\]}])/giu;
const TRAILING_URL_PUNCTUATION_PATTERN = /[.,;:!?)}\]]+$/u;

export type JoinInvitationParseResult =
  | { kind: "matched"; route: string }
  | { kind: "empty" }
  | { kind: "invalid" }
  | { kind: "ambiguous" };

function normalizeJoinToken(value: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }

  return JOIN_TOKEN_PATTERN.test(decoded) ? decoded : null;
}

function joinTokenFromPathname(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length !== 2 || segments[0] !== "join") {
    return null;
  }

  return normalizeJoinToken(segments[1] ?? "");
}

function addJoinRouteFromPathname(routes: Set<string>, pathname: string): void {
  const token = joinTokenFromPathname(pathname);
  if (token !== null) {
    routes.add(`/join/${encodeURIComponent(token)}`);
  }
}

function addJoinRouteFromUrl(routes: Set<string>, candidate: string): void {
  try {
    const url = new URL(candidate.replace(TRAILING_URL_PUNCTUATION_PATTERN, ""));
    addJoinRouteFromPathname(routes, url.pathname);
  } catch {
    // Ignore non-URL text and continue scanning for a path or raw token.
  }
}

export function parseJoinInvitation(input: string): JoinInvitationParseResult {
  const value = input.trim();
  if (value === "") {
    return { kind: "empty" };
  }

  const routes = new Set<string>();
  for (const match of value.matchAll(URL_CANDIDATE_PATTERN)) {
    addJoinRouteFromUrl(routes, match[0]);
  }

  for (const match of value.matchAll(JOIN_PATH_CANDIDATE_PATTERN)) {
    const candidate = match[1];
    if (candidate !== undefined) {
      try {
        addJoinRouteFromPathname(routes, new URL(candidate, "https://tutti.invalid").pathname);
      } catch {
        // Ignore malformed path candidates.
      }
    }
  }

  const rawToken = normalizeJoinToken(value);
  if (rawToken !== null) {
    routes.add(`/join/${encodeURIComponent(rawToken)}`);
  }

  if (routes.size === 0) {
    return { kind: "invalid" };
  }
  if (routes.size > 1) {
    return { kind: "ambiguous" };
  }

  return { kind: "matched", route: [...routes][0] as string };
}

export function joinRouteFromInviteLink(input: string): string | null {
  const result = parseJoinInvitation(input);
  return result.kind === "matched" ? result.route : null;
}
