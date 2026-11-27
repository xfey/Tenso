import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type { ActiveApprovalProjection } from "@tutti/api-client";

import type { ActiveApprovalView } from "./workspace-types.js";

function approvalDecisionLabel(kind: string | undefined, label: string, t: UiTranslator): string {
  const stock: Record<string, string> = {
    allow_once: "Allow once",
    allow_for_session: "Allow for session",
    deny: "Deny",
    cancel: "Cancel run",
  };
  return kind && stock[kind] === label ? t(label) : label;
}

function resolutionLabel(
  approval: ActiveApprovalProjection & { state: "resolved" },
  t: UiTranslator = englishText,
): string {
  const actor = approval.resolution.decided_by;
  const actorSuffix = actor === undefined ? "" : t(" by {0}", { "0": actor.display_name });
  return `${approvalDecisionLabel(approval.request.decisions.find((decision) => decision.decision_id === approval.resolution.decision_id)?.kind, approval.resolution.label, t)}${actorSuffix}`;
}

function resolutionStatus(
  approval: ActiveApprovalProjection & { state: "resolved" },
): Pick<ActiveApprovalView, "status" | "statusLabel"> {
  if (approval.resolution.outcome === "accepted") {
    return { status: "resolved", statusLabel: "resolved" };
  }

  return { status: "expired", statusLabel: approval.resolution.outcome };
}

function displaySummary(request: { summary: string; reason?: string }): string {
  return request.reason ?? request.summary;
}

export function mapActiveApproval(
  approval: ActiveApprovalProjection | undefined,
  t: UiTranslator = englishText,
): ActiveApprovalView | null {
  if (approval === undefined || approval.state === "none") {
    return null;
  }

  const request = approval.request;

  if (approval.state === "pending") {
    return {
      approvalId: request.approval_id,
      title:
        request.command && request.title === "Approve command"
          ? t("Approve command")
          : request.title,
      summary: displaySummary(request),
      requestedAt: request.requested_at,
      ...(request.command?.text === undefined
        ? {}
        : {
            detailLabel: t("Codex wants to run"),
            detail: request.command.text,
            detailCode: true,
          }),
      status: "pending",
      statusLabel: t("needs approval"),
      decisions: request.decisions.map((decision) => ({
        decisionId: decision.decision_id,
        label: approvalDecisionLabel(decision.kind, decision.label, t),
        tone: decision.tone,
      })),
    };
  }

  return {
    approvalId: request.approval_id,
    title:
      request.command && request.title === "Approve command" ? t("Approve command") : request.title,
    summary: displaySummary(request),
    requestedAt: request.requested_at,
    ...(request.command?.text === undefined
      ? {}
      : {
          detailLabel: t("Codex wants to run"),
          detail: request.command.text,
          detailCode: true,
        }),
    ...resolutionStatus(approval),
    decisions: [],
    resolutionLabel: resolutionLabel(approval, t),
  };
}
