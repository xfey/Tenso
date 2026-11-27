import type { ClarificationRoundRef } from "@tutti/shared/ids";
import {
  openNextTaskBoundClarificationRound,
  readSealedClarificationRoundsWithoutSuccessor,
} from "../collaboration-state/index.js";
import type { HostProjectStore } from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import { observeRuntime } from "../runtime-observation.js";
import { clarificationInvalidates } from "./invalidations.js";

/** A failed read-only follow-up must not leave an uneditable, sealed card forever.
 * Keep the submitted round/answers immutable and open a new writable round.
 * No task Run is dispatched and no submitted answer is silently replayed.
 */
export function reopenFailedFollowUp(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  roundId: ClarificationRoundRef;
  now: () => Date;
}): boolean {
  const sealed = readSealedClarificationRoundsWithoutSuccessor(input.store.db).find(
    ({ round, thread }) =>
      round.id === input.roundId &&
      thread.status === "active" &&
      thread.owner.kind === "task" &&
      thread.current_round_id === input.roundId,
  );
  if (sealed === undefined) return false;
  const opened = openNextTaskBoundClarificationRound(input.store.db, {
    continue_from_round_id: input.roundId,
    request_payload: sealed.round.request_payload,
    now: input.now,
  });
  const roundId = opened.round.id as ClarificationRoundRef;
  const invalidates = [
    ...clarificationInvalidates(input.roundId, opened.thread.id),
    ...clarificationInvalidates(roundId, opened.thread.id),
  ];
  observeRuntime(() => {
    input.events.publish({
      event_type: "message.created",
      payload: { message: opened.card_message },
      invalidates,
    });
    input.events.publish({
      event_type: "clarification.changed",
      payload: {
        reason: "round_opened",
        thread_id: opened.thread.id,
        round_id: roundId,
      },
      invalidates,
    });
  });
  return true;
}

export function recoverFailedFollowUps(
  input: Omit<Parameters<typeof reopenFailedFollowUp>[0], "roundId">,
): number {
  const rows = input.store.db
    .prepare<[], { owner_ref: ClarificationRoundRef }>(
      `SELECT i.owner_ref FROM clarification_threads t
      JOIN clarification_rounds r ON r.id=t.current_round_id
      JOIN control_plane_intents i ON i.owner_ref=r.id AND i.kind='task_bound_follow_up' AND i.state='failed'
      WHERE t.status='active' AND t.owner_kind='task' AND r.status='sealed' AND r.successor_status='not_materialized'
        AND NOT EXISTS (SELECT 1 FROM collaboration_paused_followups f WHERE f.round_ref=r.id)`,
    )
    .all();
  return rows.reduce(
    (count, row) => count + Number(reopenFailedFollowUp({ ...input, roundId: row.owner_ref })),
    0,
  );
}
