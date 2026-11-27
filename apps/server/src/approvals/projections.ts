import { isAbsolute, relative, resolve } from "node:path";

import { createApprovalRequestId, type ActivityRef, type TaskId } from "@tutti/shared/ids";
import type {
  ApprovalDecisionKind,
  ApprovalRequestProjection,
  ApprovalResolutionOutcome,
} from "@tutti/shared/schemas/api";
import { redactText } from "@tutti/shared/utils";

import type {
  CodexAppServerJsonRpcError,
  CodexAppServerJsonRpcServerRequest,
} from "../providers/openai/app-server/json-rpc.js";

export type ApprovalAppServerResponse =
  | { kind: "result"; result: unknown }
  | { kind: "error"; error: CodexAppServerJsonRpcError };

export type ApprovalDecisionRuntime = {
  decisionId: string;
  label: string;
  outcome: ApprovalResolutionOutcome;
  response: ApprovalAppServerResponse;
};

export type ApprovalProjectionBuildResult = {
  request: ApprovalRequestProjection;
  decisions: Map<string, ApprovalDecisionRuntime>;
};

export type ApprovalProjectionContext = {
  taskId?: TaskId;
  activityRef?: ActivityRef;
  requestedAt: string;
  expiresAt?: string;
  workspaceRoot?: string;
  codexHome?: string;
  tuttiHome?: string;
  builtInSkillsRoot?: string;
  sensitiveValues?: readonly string[];
};

const MAX_TEXT_LENGTH = 500;
const MAX_DETAIL_LENGTH = 180;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function compactText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength)}...`;
}

function underRoot(path: string, root: string): boolean {
  const relativePath = relative(root, path);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function runtimeRoots(context: ApprovalProjectionContext): Array<{ value: string; label: string }> {
  return [
    { value: context.workspaceRoot ?? "", label: "workspace" },
    { value: context.codexHome ?? "", label: "codex home" },
    { value: context.tuttiHome ?? "", label: "tutti home" },
    { value: context.builtInSkillsRoot ?? "", label: "built-in skills" },
  ].filter((entry) => entry.value !== "");
}

function labelPath(value: string, context: ApprovalProjectionContext): string {
  const redacted = redactKnownValues(value, context);
  if (!isAbsolute(value)) {
    return compactText(redacted, MAX_DETAIL_LENGTH);
  }

  const resolved = resolve(value);
  for (const root of runtimeRoots(context)) {
    const resolvedRoot = resolve(root.value);
    if (!underRoot(resolved, resolvedRoot)) {
      continue;
    }

    const relativePath = relative(resolvedRoot, resolved);
    return relativePath === ""
      ? root.label
      : `${root.label}/${relativePath.split(/[\\/]+/u).join("/")}`;
  }

  return "[REDACTED_PATH]";
}

function redactKnownValues(value: string, context: ApprovalProjectionContext): string {
  let redacted = redactText(value);
  for (const root of runtimeRoots(context)) {
    redacted = redacted.split(root.value).join(root.label);
  }
  for (const sensitiveValue of context.sensitiveValues ?? []) {
    if (sensitiveValue !== "") {
      redacted = redacted.split(sensitiveValue).join("[REDACTED]");
    }
  }

  return redacted;
}

function safeText(value: string, context: ApprovalProjectionContext, maxLength = MAX_TEXT_LENGTH): string {
  return compactText(redactKnownValues(value, context), maxLength) || "[redacted]";
}

function commandText(value: unknown, context: ApprovalProjectionContext): string | undefined {
  if (typeof value === "string") {
    return safeText(value, context);
  }
  if (Array.isArray(value)) {
    const parts = value.filter((part): part is string => typeof part === "string");
    if (parts.length > 0) {
      return safeText(parts.join(" "), context);
    }
  }

  return undefined;
}

function reasonText(params: Record<string, unknown>, context: ApprovalProjectionContext): string | undefined {
  const reason = nonEmptyString(params.reason);
  return reason === undefined ? undefined : safeText(reason, context, MAX_DETAIL_LENGTH);
}

function decisionOption(input: {
  decisionId: string;
  kind: ApprovalDecisionKind;
  label: string;
  tone: "primary" | "neutral" | "danger";
  outcome: ApprovalResolutionOutcome;
  response: ApprovalAppServerResponse;
}): {
  projection: ApprovalRequestProjection["decisions"][number];
  runtime: ApprovalDecisionRuntime;
} {
  return {
    projection: {
      decision_id: input.decisionId,
      kind: input.kind,
      label: input.label,
      tone: input.tone,
    },
    runtime: {
      decisionId: input.decisionId,
      label: input.label,
      outcome: input.outcome,
      response: input.response,
    },
  };
}

function requestedSimpleDecision(params: Record<string, unknown>, decision: string): boolean {
  if (!Array.isArray(params.availableDecisions)) {
    return true;
  }

  return params.availableDecisions.includes(decision);
}

function commandDecisionOptions(params: Record<string, unknown>, legacy: boolean) {
  const options = [
    ...(requestedSimpleDecision(params, legacy ? "approved" : "accept")
      ? [
          decisionOption({
            decisionId: "allow_once",
            kind: "allow_once" as const,
            label: "Allow once",
            tone: "primary" as const,
            outcome: "accepted" as const,
            response: {
              kind: "result" as const,
              result: { decision: legacy ? "approved" : "accept" },
            },
          }),
        ]
      : []),
    ...(requestedSimpleDecision(params, legacy ? "approved_for_session" : "acceptForSession")
      ? [
          decisionOption({
            decisionId: "allow_session",
            kind: "allow_session" as const,
            label: "Allow for session",
            tone: "neutral" as const,
            outcome: "accepted" as const,
            response: {
              kind: "result" as const,
              result: { decision: legacy ? "approved_for_session" : "acceptForSession" },
            },
          }),
        ]
      : []),
    ...(requestedSimpleDecision(params, legacy ? "denied" : "decline")
      ? [
          decisionOption({
            decisionId: "deny",
            kind: "deny" as const,
            label: "Deny",
            tone: "danger" as const,
            outcome: "declined" as const,
            response: {
              kind: "result" as const,
              result: { decision: legacy ? "denied" : "decline" },
            },
          }),
        ]
      : []),
    ...(requestedSimpleDecision(params, legacy ? "abort" : "cancel")
      ? [
          decisionOption({
            decisionId: "cancel",
            kind: "cancel" as const,
            label: "Cancel run",
            tone: "danger" as const,
            outcome: "cancelled" as const,
            response: {
              kind: "result" as const,
              result: { decision: legacy ? "abort" : "cancel" },
            },
          }),
        ]
      : []),
  ];

  return options.length === 0
    ? [
        decisionOption({
          decisionId: "cancel",
          kind: "cancel",
          label: "Cancel run",
          tone: "danger",
          outcome: "cancelled",
          response: {
            kind: "error",
            error: {
              code: "approval_cancelled",
              message: "Approval request was cancelled.",
            },
          },
        }),
      ]
    : options;
}

function permissionsDecisionOptions(permissions: unknown) {
  return [
    decisionOption({
      decisionId: "allow_once",
      kind: "allow_once",
      label: "Allow once",
      tone: "primary",
      outcome: "accepted",
      response: {
        kind: "result",
        result: { permissions, scope: "turn" },
      },
    }),
    decisionOption({
      decisionId: "allow_session",
      kind: "allow_session",
      label: "Allow for session",
      tone: "neutral",
      outcome: "accepted",
      response: {
        kind: "result",
        result: { permissions, scope: "session" },
      },
    }),
    decisionOption({
      decisionId: "deny",
      kind: "deny",
      label: "Deny",
      tone: "danger",
      outcome: "declined",
      response: {
        kind: "error",
        error: {
          code: "approval_declined",
          message: "Approval request was declined.",
        },
      },
    }),
    decisionOption({
      decisionId: "cancel",
      kind: "cancel",
      label: "Cancel run",
      tone: "danger",
      outcome: "cancelled",
      response: {
        kind: "error",
        error: {
          code: "approval_cancelled",
          message: "Approval request was cancelled.",
        },
      },
    }),
  ];
}

function decisionMap(
  options: ReturnType<typeof decisionOption>[],
): {
  projections: ApprovalRequestProjection["decisions"];
  runtimes: Map<string, ApprovalDecisionRuntime>;
} {
  return {
    projections: options.map((option) => option.projection),
    runtimes: new Map(options.map((option) => [option.runtime.decisionId, option.runtime])),
  };
}

function commandActions(
  value: unknown,
  context: ApprovalProjectionContext,
): NonNullable<NonNullable<ApprovalRequestProjection["command"]>["actions"]> | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const actions = value
    .filter(isRecord)
    .map((action) => {
      const rawCommand = nonEmptyString(action.command);
      const label =
        nonEmptyString(action.name) ??
        nonEmptyString(action.type) ??
        (rawCommand === undefined ? "Command action" : safeText(rawCommand, context, 80));
      const rawDetail =
        nonEmptyString(action.path) ??
        nonEmptyString(action.query) ??
        (rawCommand === undefined ? undefined : safeText(rawCommand, context, MAX_DETAIL_LENGTH));
      const detail =
        rawDetail === undefined
          ? undefined
          : action.path === rawDetail
            ? labelPath(rawDetail, context)
            : safeText(rawDetail, context, MAX_DETAIL_LENGTH);

      return {
        label: safeText(label, context, 80),
        ...(detail === undefined ? {} : { detail }),
      };
    })
    .slice(0, 6);

  return actions.length === 0 ? undefined : actions;
}

function networkProjection(value: unknown) {
  if (!isRecord(value)) {
    return undefined;
  }

  const host = nonEmptyString(value.host);
  const protocol = nonEmptyString(value.protocol);
  if (host === undefined || protocol === undefined) {
    return undefined;
  }

  return { host: redactText(host), protocol: redactText(protocol) };
}

function permissionsProjection(
  value: unknown,
  context: ApprovalProjectionContext,
): ApprovalRequestProjection["permissions"] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const projection: NonNullable<ApprovalRequestProjection["permissions"]> = {};
  if (isRecord(value.network) && typeof value.network.enabled === "boolean") {
    projection.network = { enabled: value.network.enabled };
  }
  if (isRecord(value.fileSystem)) {
    const filesystem: NonNullable<
      NonNullable<ApprovalRequestProjection["permissions"]>["filesystem"]
    > = {};
    if (Array.isArray(value.fileSystem.read)) {
      filesystem.read = value.fileSystem.read
        .filter((item): item is string => typeof item === "string" && item.trim() !== "")
        .map((item) => labelPath(item, context))
        .slice(0, 20);
    }
    if (Array.isArray(value.fileSystem.write)) {
      filesystem.write = value.fileSystem.write
        .filter((item): item is string => typeof item === "string" && item.trim() !== "")
        .map((item) => labelPath(item, context))
        .slice(0, 20);
    }
    if (filesystem.read !== undefined || filesystem.write !== undefined) {
      projection.filesystem = filesystem;
    }
  }

  return projection.network === undefined && projection.filesystem === undefined
    ? undefined
    : projection;
}

function fileChangeProjection(
  params: Record<string, unknown>,
  context: ApprovalProjectionContext,
): ApprovalRequestProjection["file_change"] | undefined {
  const grantRoot = nonEmptyString(params.grantRoot);
  const fileChanges = isRecord(params.fileChanges) ? Object.keys(params.fileChanges) : [];
  const paths = fileChanges.map((path) => labelPath(path, context)).slice(0, 20);

  if (grantRoot === undefined && paths.length === 0) {
    return undefined;
  }

  return {
    ...(grantRoot === undefined ? {} : { grant_root_label: labelPath(grantRoot, context) }),
    ...(paths.length === 0 ? {} : { paths }),
  };
}

function baseRequest(input: {
  context: ApprovalProjectionContext;
  kind: ApprovalRequestProjection["request_kind"];
  title: string;
  summary: string;
  params: Record<string, unknown>;
  decisions: ReturnType<typeof decisionMap>;
}): ApprovalRequestProjection {
  const request: ApprovalRequestProjection = {
    approval_id: createApprovalRequestId(),
    request_kind: input.kind,
    title: input.title,
    summary: input.summary,
    requested_at: input.context.requestedAt,
    decisions: input.decisions.projections,
  };
  const reason = reasonText(input.params, input.context);
  if (reason !== undefined) {
    request.reason = reason;
  }
  if (input.context.expiresAt !== undefined) {
    request.expires_at = input.context.expiresAt;
  }
  if (input.context.taskId !== undefined) {
    request.task_id = input.context.taskId;
  }
  if (input.context.activityRef !== undefined) {
    request.activity_ref = input.context.activityRef;
  }

  return request;
}

function buildCommandApproval(input: {
  request: CodexAppServerJsonRpcServerRequest;
  context: ApprovalProjectionContext;
  legacy: boolean;
}): ApprovalProjectionBuildResult | null {
  if (!isRecord(input.request.params)) {
    return null;
  }

  const params = input.request.params;
  const text = commandText(params.command, input.context);
  const decisions = decisionMap(commandDecisionOptions(params, input.legacy));
  const request = baseRequest({
    context: input.context,
    kind: input.legacy ? "legacy_exec_command" : "command_execution",
    title: "Approve command",
    summary: text === undefined ? "Codex wants to run a command." : `Codex wants to run: ${text}`,
    params,
    decisions,
  });
  const cwd = nonEmptyString(params.cwd);
  const actions = commandActions(params.commandActions ?? params.parsedCmd, input.context);
  const network = networkProjection(params.networkApprovalContext);
  request.command = {
    text: text ?? "[redacted command]",
  };
  if (cwd !== undefined) {
    request.command.cwd_label = labelPath(cwd, input.context);
  }
  if (actions !== undefined) {
    request.command.actions = actions;
  }
  if (network !== undefined) {
    request.command.network = network;
  }

  return { request, decisions: decisions.runtimes };
}

function buildFileChangeApproval(input: {
  request: CodexAppServerJsonRpcServerRequest;
  context: ApprovalProjectionContext;
  legacy: boolean;
}): ApprovalProjectionBuildResult | null {
  if (!isRecord(input.request.params)) {
    return null;
  }

  const params = input.request.params;
  const decisions = decisionMap(commandDecisionOptions(params, input.legacy));
  const request = baseRequest({
    context: input.context,
    kind: input.legacy ? "legacy_apply_patch" : "file_change",
    title: "Approve file changes",
    summary: "Codex wants permission to write files.",
    params,
    decisions,
  });
  const fileChange = fileChangeProjection(params, input.context);
  if (fileChange !== undefined) {
    request.file_change = fileChange;
  }

  return { request, decisions: decisions.runtimes };
}

function buildPermissionsApproval(
  request: CodexAppServerJsonRpcServerRequest,
  context: ApprovalProjectionContext,
): ApprovalProjectionBuildResult | null {
  if (!isRecord(request.params)) {
    return null;
  }

  const params = request.params;
  const permissions = params.permissions;
  const decisions = decisionMap(permissionsDecisionOptions(permissions));
  const projection = baseRequest({
    context,
    kind: "permissions",
    title: "Approve permissions",
    summary: "Codex wants additional runtime permissions.",
    params,
    decisions,
  });
  const permissionsDetails = permissionsProjection(permissions, context);
  if (permissionsDetails !== undefined) {
    projection.permissions = permissionsDetails;
  }
  if (nonEmptyString(params.cwd) !== undefined) {
    projection.command = {
      text: "request permissions",
      cwd_label: labelPath(String(params.cwd), context),
    };
  }

  return { request: projection, decisions: decisions.runtimes };
}

export function buildApprovalProjection(
  request: CodexAppServerJsonRpcServerRequest,
  context: ApprovalProjectionContext,
): ApprovalProjectionBuildResult | null {
  switch (request.method) {
    case "item/commandExecution/requestApproval":
      return buildCommandApproval({ request, context, legacy: false });
    case "item/fileChange/requestApproval":
      return buildFileChangeApproval({ request, context, legacy: false });
    case "item/permissions/requestApproval":
      return buildPermissionsApproval(request, context);
    case "execCommandApproval":
      return buildCommandApproval({ request, context, legacy: true });
    case "applyPatchApproval":
      return buildFileChangeApproval({ request, context, legacy: true });
    default:
      return null;
  }
}
