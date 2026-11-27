import {
  ID_PREFIXES,
  isPrefixedId,
  type RelayDesktopEntryContinuationRef,
} from "@tutti/shared/ids";
import { parseDesktopNavigation, type DesktopNavigation } from "@tutti/shared/utils";
import {
  DESKTOP_ENTRY_COMPLETION_TOKEN_LENGTH,
  DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH,
} from "@tutti/shared/schemas/api";

export const TUTTI_DESKTOP_PROJECTS_URL = "tenso://projects";

export type TuttiDesktopIntent =
  | { kind: "projects" }
  | { kind: "projects-navigation"; navigation: DesktopNavigation }
  | {
      kind: "projects-continuation";
      continuationRef: RelayDesktopEntryContinuationRef;
      completionToken: string;
      payloadKey: string;
    };

export class TuttiDesktopProtocolError extends Error {
  constructor() {
    super("The Tenso desktop destination is invalid.");
    this.name = "TuttiDesktopProtocolError";
  }
}

export function parseTuttiDesktopUrl(value: string): TuttiDesktopIntent {
  if (value.length >= 4096) throw new TuttiDesktopProtocolError();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TuttiDesktopProtocolError();
  }

  const baseInvalid =
    url.protocol !== "tenso:" ||
    url.hostname !== "projects" ||
    (url.pathname !== "" && url.pathname !== "/") ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.hash !== "";
  if (baseInvalid) {
    throw new TuttiDesktopProtocolError();
  }

  if (url.search === "") {
    return { kind: "projects" };
  }

  const parameters = url.searchParams;
  const navigation = parseDesktopNavigation([...parameters]);
  if (navigation) return { kind: "projects-navigation", navigation };
  if (
    parameters.size !== 3 ||
    parameters.getAll("continuation").length !== 1 ||
    parameters.getAll("completion_token").length !== 1 ||
    parameters.getAll("payload_key").length !== 1
  ) {
    throw new TuttiDesktopProtocolError();
  }
  const continuationRef = parameters.get("continuation") ?? "";
  const completionToken = parameters.get("completion_token") ?? "";
  const payloadKey = parameters.get("payload_key") ?? "";
  if (
    !isPrefixedId(continuationRef, ID_PREFIXES.relayDesktopEntryContinuation) ||
    !new RegExp(`^[A-Za-z0-9_-]{${DESKTOP_ENTRY_COMPLETION_TOKEN_LENGTH}}$`, "u").test(
      completionToken,
    ) ||
    !new RegExp(`^[A-Za-z0-9_-]{${DESKTOP_ENTRY_PAYLOAD_KEY_LENGTH}}$`, "u").test(payloadKey)
  ) {
    throw new TuttiDesktopProtocolError();
  }

  return {
    kind: "projects-continuation",
    continuationRef,
    completionToken,
    payloadKey,
  };
}
