import type {
  ClarificationRoundRef,
  ClarificationThreadRef,
  IdempotencyKey,
} from "@tutti/shared/ids";
import {
  isTrustedClarificationCommand,
  type TrustedClarificationCommand,
  type IntegrationClarificationResponse,
} from "@tutti/shared/schemas/internal";
import {
  readActiveClarificationProjection,
  readClarificationRoundProjection,
  readClarificationThreadResponse,
} from "../collaboration-state/index.js";
import type { Phase5ControlPlane } from "../control-plane/index.js";
import type { HostProjectStore } from "../store/index.js";
import { submitClarificationAnswers } from "./clarification.js";

export function executeTrustedClarification(options: {
  store: HostProjectStore;
  controlPlane: Phase5ControlPlane;
  command: TrustedClarificationCommand;
  now?: () => Date;
}): IntegrationClarificationResponse {
  const { command, store } = options;
  if (!isTrustedClarificationCommand(command))
    return {
      protocol_version: 1,
      disposition: { kind: "invalid", reason_code: "trusted_clarification_invalid" },
    };
  if (command.operation.kind === "submit")
    return {
      protocol_version: 1,
      disposition: {
        kind: "submitted",
        response: submitClarificationAnswers({
          store,
          controlPlane: options.controlPlane,
          commandId: command.command_id as IdempotencyKey,
          roundId: command.operation.round_id as ClarificationRoundRef,
          payload: { expected_answer_revision: command.operation.expected_answer_revision },
          ...(options.now === undefined ? {} : { now: options.now }),
        }),
      },
    };
  const round =
    command.operation.round_id === undefined
      ? null
      : readClarificationRoundProjection(
          store.db,
          command.operation.round_id as ClarificationRoundRef,
        );
  const thread =
    round === null
      ? null
      : readClarificationThreadResponse(store.db, round.thread_id as ClarificationThreadRef)
          ?.thread;
  return {
    protocol_version: 1,
    disposition: {
      kind: "queried",
      active: readActiveClarificationProjection(store.db),
      ...(round === null || thread == null ? {} : { selected: { round, thread } }),
    },
  };
}
