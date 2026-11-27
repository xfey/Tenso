import type { ActivityRef } from "@tutti/shared/ids";

import type { SqliteDatabase } from "../store/index.js";
import {
  enqueueControlPlaneIntent,
  readControlPlaneIntentByDedupeKey,
  settleClaimedControlPlaneIntent,
  settlePendingControlPlaneIntent,
} from "./dispatch-intents.js";

export function enqueueRunDispatchIntent(
  db: SqliteDatabase,
  input: { activityRef: ActivityRef; now: () => Date },
) {
  return enqueueControlPlaneIntent(db, {
    kind: "run_dispatch",
    ownerKind: "task_run",
    ownerRef: input.activityRef,
    dedupeKey: `run_dispatch:${input.activityRef}`,
    lane: "run",
    priority: 10,
    now: input.now,
  });
}

export function settleRunDispatchIntentAfterRecovery(
  db: SqliteDatabase,
  input: { activityRef: ActivityRef; errorCode: string; now: () => Date },
): boolean {
  const intent = readControlPlaneIntentByDedupeKey(db, `run_dispatch:${input.activityRef}`);
  if (
    intent === null ||
    intent.state === "completed" ||
    intent.state === "failed" ||
    intent.state === "cancelled"
  ) {
    return false;
  }
  if (intent.state === "pending") {
    return (
      settlePendingControlPlaneIntent(db, {
        intentId: intent.intent_id,
        state: "completed",
        errorCode: input.errorCode,
        now: input.now,
      }) !== null
    );
  }
  if (intent.claim_token === undefined) {
    return false;
  }
  return (
    settleClaimedControlPlaneIntent(db, {
      intentId: intent.intent_id,
      claimToken: intent.claim_token,
      state: "completed",
      errorCode: input.errorCode,
      now: input.now,
    }) !== null
  );
}
