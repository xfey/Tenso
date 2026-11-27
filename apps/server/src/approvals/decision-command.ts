import type { ApprovalRequestId, IdempotencyKey } from "@tutti/shared/ids";
import type { DecideApprovalDisposition, DecideApprovalResult } from "@tutti/shared/schemas/api";

import { executeIdempotentCommand } from "../server-shell/command-idempotency/index.js";
import type { SqliteDatabase } from "../store/index.js";

import type { ApprovalDecisionActor, ApprovalRequestManager } from "./manager.js";

export function executeApprovalDecisionCommand(input: {
  db: SqliteDatabase;
  approvalManager?: ApprovalRequestManager;
  commandId: IdempotencyKey;
  approvalId: ApprovalRequestId;
  decisionId: string;
  actor: ApprovalDecisionActor;
  now?: () => Date;
}) {
  return executeIdempotentCommand<DecideApprovalDisposition, DecideApprovalResult>({
    db: input.db,
    command_id: input.commandId,
    command_name: "approval.decide",
    target_ref: input.approvalId,
    payload: { decision_id: input.decisionId },
    ...(input.now === undefined ? {} : { now: input.now }),
    execute: () =>
      input.approvalManager?.decide({
        approvalId: input.approvalId,
        payload: { decision_id: input.decisionId },
        actor: input.actor,
      }) ?? {
        disposition: { kind: "stale_approval" },
        result: { approval: { state: "none" } },
      },
  });
}
