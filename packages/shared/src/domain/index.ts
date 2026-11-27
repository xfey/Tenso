import type {
  ActivityRef,
  ClarificationRoundRef,
  ClarificationThreadRef,
  IdempotencyKey,
  TaskId,
  WorkflowInvocationRef,
} from "../ids/index.js";

export type {
  ActivityRef,
  ClarificationInteractionResponseId,
  ClarificationRoundRef,
  ClarificationThreadRef,
  EventRef,
  HostConnectionRef,
  IdempotencyKey,
  JoinTokenRef,
  MessageId,
  ProjectId,
  RecoverySummaryId,
  RelayAccountRef,
  RelayAccountSessionRef,
  RelayClientSessionId,
  RelayMembershipRef,
  RelayProjectRef,
  RunResultId,
  TaskId,
  TaskModuleId,
  WorkflowInvocationRef,
} from "../ids/index.js";

export type IsoDateTimeString = string;
export type Cursor = string;

export const PROJECT_SURFACES = ["standalone", "feishu"] as const;
export type ProjectSurface = (typeof PROJECT_SURFACES)[number];

export type ProjectSurfaceProfile = {
  kind: ProjectSurface;
  version: 1;
};

export function createProjectSurfaceProfile(
  kind: ProjectSurface = "standalone",
): ProjectSurfaceProfile {
  return { kind, version: 1 };
}

export function isProjectSurface(value: unknown): value is ProjectSurface {
  return value === "standalone" || value === "feishu";
}

export function isProjectSurfaceProfile(value: unknown): value is ProjectSurfaceProfile {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { version?: unknown }).version === 1 &&
    isProjectSurface((value as { kind?: unknown }).kind)
  );
}

export const ACCOUNT_AVATAR_COLORS = ["green", "blue", "yellow", "neutral"] as const;
export const ACCOUNT_DISPLAY_NAME_MAX_GRAPHEMES = 16;
export const ACCOUNT_AVATAR_INITIALS_MAX_GRAPHEMES = 2;

export type AccountAvatarColor = (typeof ACCOUNT_AVATAR_COLORS)[number];

export type AccountAvatarProjection =
  | {
      kind: "initials";
      initials: string;
      color: AccountAvatarColor;
    }
  | {
      kind: "image";
      image_url: string;
      initials: string;
      color: AccountAvatarColor;
    };

export function accountNameGraphemes(value: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(value), (segment) => segment.segment);
  }

  return Array.from(value);
}

export function takeAccountNameGraphemes(value: string, count: number): string {
  return accountNameGraphemes(value).slice(0, count).join("");
}

export function normalizeAccountDisplayName(value: string): string {
  return value.trim().replace(/\s+/gu, " ");
}

function firstAccountNameGrapheme(value: string): string {
  return accountNameGraphemes(value)[0] ?? "";
}

export function createAccountAvatarInitials(displayName: string): string {
  const words = normalizeAccountDisplayName(displayName).split(" ").filter(Boolean);
  const initials =
    words.length >= 2
      ? `${firstAccountNameGrapheme(words[0] ?? "")}${firstAccountNameGrapheme(
          words[words.length - 1] ?? "",
        )}`
      : takeAccountNameGraphemes(words[0] ?? displayName, ACCOUNT_AVATAR_INITIALS_MAX_GRAPHEMES);

  const normalized = initials.trim().toLocaleUpperCase("en-US");
  return normalized === "" ? "?" : normalized;
}

export const WORKFLOW_KINDS = [
  "project_context_bootstrap",
  "scratchpad_refresh",
  "task_compile",
  "context_sync",
  "reference_summary_refresh",
  "recovery_check",
  "follow_up_check",
] as const;

export type WorkflowKind = (typeof WORKFLOW_KINDS)[number];

export type WorkflowInvocationOwner =
  | { kind: "project" }
  | { kind: "task"; task_id: TaskId }
  | {
      kind: "clarification_thread";
      clarification_thread_ref: ClarificationThreadRef;
    };

export type WorkflowInvocation = {
  workflow_ref: WorkflowInvocationRef;
  workflow_kind: WorkflowKind;
  owner: WorkflowInvocationOwner;
  created_from_command_ref?: IdempotencyKey;
  created_at: IsoDateTimeString;
};

export type ResultAnchor =
  | { kind: "task"; task_id: TaskId }
  | { kind: "workflow"; workflow_ref: WorkflowInvocationRef }
  | { kind: "project" }
  | { kind: "clarification_round"; clarification_round_ref: ClarificationRoundRef };

export type RunLineage = {
  attempt: number;
  kind: "initial" | "continuation" | "retry";
  parent_activity_ref?: ActivityRef;
  root_activity_ref?: ActivityRef;
};

export { default as curatedSkillCatalog } from "./skill-catalog.json" with { type: "json" };
