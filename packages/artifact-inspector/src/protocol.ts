import {
  ARTIFACT_INSPECTOR_PROTOCOL,
  ARTIFACT_INSPECTOR_VERSION,
  type ArtifactCandidateSummary,
  type ArtifactElementTarget,
} from "./model.js";

const MAX_CHANNEL_ID_LENGTH = 128;
const MAX_REQUEST_ID_LENGTH = 128;
const MAX_DOCUMENT_URL_LENGTH = 2_048;
const MAX_CANDIDATES = 6;
const MAX_UNAVAILABLE_REASON_LENGTH = 240;

const SEMANTIC_STATE_KEYS = [
  "expanded",
  "selected",
  "checked",
  "pressed",
  "disabled",
] as const;

export type ArtifactInspectorEnvelope<TType extends string = string, TPayload = unknown> = {
  protocol: typeof ARTIFACT_INSPECTOR_PROTOCOL;
  version: typeof ARTIFACT_INSPECTOR_VERSION;
  channel_id: string;
  request_id?: string;
  type: TType;
  payload: TPayload;
};

export type ArtifactInspectorConnectEnvelope = ArtifactInspectorEnvelope<
  "connect",
  Record<string, never>
>;

export type ArtifactInspectorControllerCommand =
  | ArtifactInspectorEnvelope<"activate", Record<string, never>>
  | ArtifactInspectorEnvelope<"deactivate", Record<string, never>>
  | ArtifactInspectorEnvelope<
      "confirm_candidate",
      { capture_id: string; candidate_index: number }
    >
  | ArtifactInspectorEnvelope<"resolve", { target: ArtifactElementTarget }>
  | ArtifactInspectorEnvelope<"clear_highlight", Record<string, never>>;

export type ArtifactInspectorBridgeEvent =
  | ArtifactInspectorEnvelope<
      "ready",
      { document_url: string; inspector_version: typeof ARTIFACT_INSPECTOR_VERSION }
    >
  | ArtifactInspectorEnvelope<
      "candidates",
      {
        capture_id: string;
        recommended_index: number;
        items: ArtifactCandidateSummary[];
      }
    >
  | ArtifactInspectorEnvelope<"selection", { target: ArtifactElementTarget }>
  | ArtifactInspectorEnvelope<
      "resolution",
      { status: "exact" | "context_only" | "ambiguous" | "missing" }
    >
  | ArtifactInspectorEnvelope<"document_changed", { document_url: string }>
  | ArtifactInspectorEnvelope<"unavailable", { reason: string }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isEmptyRecord(value: unknown): value is Record<string, never> {
  return isRecord(value) && Object.keys(value).length === 0;
}

function isBoundedString(value: unknown, maxLength: number, allowEmpty = false): value is string {
  return (
    typeof value === "string" &&
    value.length <= maxLength &&
    (allowEmpty || value.length > 0)
  );
}

export function createArtifactInspectorEnvelope<TType extends string, TPayload>(options: {
  channelId: string;
  type: TType;
  payload: TPayload;
  requestId?: string;
}): ArtifactInspectorEnvelope<TType, TPayload> {
  return {
    protocol: ARTIFACT_INSPECTOR_PROTOCOL,
    version: ARTIFACT_INSPECTOR_VERSION,
    channel_id: options.channelId,
    ...(options.requestId === undefined ? {} : { request_id: options.requestId }),
    type: options.type,
    payload: options.payload,
  };
}

export function isArtifactInspectorEnvelope(value: unknown): value is ArtifactInspectorEnvelope {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.protocol === ARTIFACT_INSPECTOR_PROTOCOL &&
    value.version === ARTIFACT_INSPECTOR_VERSION &&
    isBoundedString(value.channel_id, MAX_CHANNEL_ID_LENGTH) &&
    (value.request_id === undefined ||
      isBoundedString(value.request_id, MAX_REQUEST_ID_LENGTH)) &&
    isBoundedString(value.type, 64) &&
    "payload" in value
  );
}

export function isArtifactInspectorConnectEnvelope(
  value: unknown,
): value is ArtifactInspectorConnectEnvelope {
  return (
    isArtifactInspectorEnvelope(value) &&
    value.type === "connect" &&
    isEmptyRecord(value.payload)
  );
}

export function isArtifactInspectorControllerCommand(
  value: unknown,
): value is ArtifactInspectorControllerCommand {
  if (!isArtifactInspectorEnvelope(value) || !isRecord(value.payload)) {
    return false;
  }

  if (value.type === "activate" || value.type === "deactivate" || value.type === "clear_highlight") {
    return isEmptyRecord(value.payload);
  }
  if (value.type === "confirm_candidate") {
    return (
      isBoundedString(value.payload.capture_id, MAX_REQUEST_ID_LENGTH) &&
      Number.isInteger(value.payload.candidate_index) &&
      Number(value.payload.candidate_index) >= 0 &&
      Number(value.payload.candidate_index) < MAX_CANDIDATES
    );
  }
  if (value.type === "resolve") {
    return isArtifactElementTarget(value.payload.target);
  }
  return false;
}

export function isSafeRelativeDocumentUrl(value: unknown): value is string {
  if (!isBoundedString(value, MAX_DOCUMENT_URL_LENGTH)) {
    return false;
  }
  try {
    const parsed = new URL(value, "https://artifact.invalid");
    return parsed.origin === "https://artifact.invalid" && value.startsWith("/");
  } catch {
    return false;
  }
}

export function currentArtifactDocumentUrl(locationValue: Location = window.location): string {
  return `${locationValue.pathname}${locationValue.search}${locationValue.hash}`;
}

function isOptionalBoundedString(
  value: unknown,
  maxLength: number,
): value is string | undefined {
  return value === undefined || isBoundedString(value, maxLength);
}

function isSemanticContext(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["tag_name", "role", "accessible_name"]) &&
    isBoundedString(value.tag_name, 64) &&
    isOptionalBoundedString(value.role, 64) &&
    isOptionalBoundedString(value.accessible_name, 160)
  );
}

function isSemanticSnapshot(value: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value.context) || value.context.length > 3) {
    return false;
  }
  if (
    !hasOnlyKeys(value, [
      "element_kind",
      "tag_name",
      "role",
      "accessible_name",
      "text_excerpt",
      "context",
      "state",
    ])
  ) {
    return false;
  }
  const state = value.state;
  if (
    state !== undefined &&
    (!isRecord(state) ||
      !hasOnlyKeys(state, SEMANTIC_STATE_KEYS) ||
      !Object.values(state).every((item) => typeof item === "boolean"))
  ) {
    return false;
  }
  return (
    (value.element_kind === "control" ||
      value.element_kind === "content" ||
      value.element_kind === "container") &&
    isBoundedString(value.tag_name, 64) &&
    isOptionalBoundedString(value.role, 64) &&
    isOptionalBoundedString(value.accessible_name, 160) &&
    isOptionalBoundedString(value.text_excerpt, 280) &&
    value.context.every(isSemanticContext)
  );
}

function isStableAttributes(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["id", "test_id"]) &&
    isOptionalBoundedString(value.id, 128) &&
    isOptionalBoundedString(value.test_id, 160) &&
    (value.id !== undefined || value.test_id !== undefined)
  );
}

function isElementAnchor(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "version",
      "explicit_anchor",
      "stable_attributes",
      "semantic_path",
      "selector_path",
    ]) ||
    value.version !== 1 ||
    !Array.isArray(value.semantic_path) ||
    value.semantic_path.length > 4 ||
    !Array.isArray(value.selector_path) ||
    value.selector_path.length === 0 ||
    value.selector_path.length > 4
  ) {
    return false;
  }
  return (
    isOptionalBoundedString(value.explicit_anchor, 160) &&
    (value.stable_attributes === undefined || isStableAttributes(value.stable_attributes)) &&
    value.semantic_path.every(
      (item) =>
        isRecord(item) &&
        hasOnlyKeys(item, ["role", "accessible_name"]) &&
        (item.role !== undefined || item.accessible_name !== undefined) &&
        isOptionalBoundedString(item.role, 64) &&
        isOptionalBoundedString(item.accessible_name, 160),
    ) &&
    value.selector_path.every(
      (segment) =>
        isRecord(segment) &&
        hasOnlyKeys(segment, ["root", "selector"]) &&
        (segment.root === "document" || segment.root === "open_shadow_root") &&
        isBoundedString(segment.selector, 1_024),
    )
  );
}

export function isArtifactElementTarget(value: unknown): value is ArtifactElementTarget {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["snapshot", "anchor", "fallback_context"]) ||
    !isSemanticSnapshot(value.snapshot) ||
    !isElementAnchor(value.anchor)
  ) {
    return false;
  }
  return (
    value.fallback_context === undefined ||
    (isRecord(value.fallback_context) &&
      hasOnlyKeys(value.fallback_context, ["snapshot", "anchor"]) &&
      isSemanticSnapshot(value.fallback_context.snapshot) &&
      isElementAnchor(value.fallback_context.anchor))
  );
}


function isCandidateSummary(value: unknown): value is ArtifactCandidateSummary {
  return (
    isRecord(value) &&
    Number.isInteger(value.candidate_index) &&
    Number(value.candidate_index) >= 0 &&
    Number(value.candidate_index) < MAX_CANDIDATES &&
    isSemanticSnapshot(
      Object.fromEntries(Object.entries(value).filter(([key]) => key !== "candidate_index")),
    )
  );
}

export function isArtifactInspectorBridgeEvent(
  value: unknown,
): value is ArtifactInspectorBridgeEvent {
  if (!isArtifactInspectorEnvelope(value) || !isRecord(value.payload)) {
    return false;
  }
  if (value.type === "ready") {
    return (
      hasOnlyKeys(value.payload, ["document_url", "inspector_version"]) &&
      isSafeRelativeDocumentUrl(value.payload.document_url) &&
      value.payload.inspector_version === ARTIFACT_INSPECTOR_VERSION
    );
  }
  if (value.type === "candidates") {
    return (
      hasOnlyKeys(value.payload, ["capture_id", "recommended_index", "items"]) &&
      isBoundedString(value.payload.capture_id, MAX_REQUEST_ID_LENGTH) &&
      Number.isInteger(value.payload.recommended_index) &&
      Number(value.payload.recommended_index) >= 0 &&
      Array.isArray(value.payload.items) &&
      value.payload.items.length > 0 &&
      value.payload.items.length <= MAX_CANDIDATES &&
      Number(value.payload.recommended_index) < value.payload.items.length &&
      value.payload.items.every(isCandidateSummary)
    );
  }
  if (value.type === "selection") {
    return (
      hasOnlyKeys(value.payload, ["target"]) &&
      isArtifactElementTarget(value.payload.target)
    );
  }
  if (value.type === "resolution") {
    return (
      hasOnlyKeys(value.payload, ["status"]) &&
      (value.payload.status === "exact" ||
        value.payload.status === "context_only" ||
        value.payload.status === "ambiguous" ||
        value.payload.status === "missing")
    );
  }
  if (value.type === "document_changed") {
    return (
      hasOnlyKeys(value.payload, ["document_url"]) &&
      isSafeRelativeDocumentUrl(value.payload.document_url)
    );
  }
  if (value.type === "unavailable") {
    return (
      hasOnlyKeys(value.payload, ["reason"]) &&
      isBoundedString(value.payload.reason, MAX_UNAVAILABLE_REASON_LENGTH)
    );
  }
  return false;
}
