import {
  markScratchpadRefreshFailed,
  readScratchpadSourceState,
} from "../collaboration-state/index.js";
import type { HostProjectStore } from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { QueryInvalidateEventPayload } from "@tutti/shared/schemas/api";
import { recoverFailedTaskCompileAdmissions } from "./task-compile-recovery.js";
import { recoverFailedFollowUps } from "./follow-up-recovery.js";
import { readControlPlaneIntent } from "./dispatch-intents.js";

/** Retry failed cleanup, never the model call or workspace mutation. */
export function reconcileFailedProcedures(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  now: () => Date;
}): boolean {
  const compileCount = recoverFailedTaskCompileAdmissions(input.store.db, input.now);
  const followUpCount = recoverFailedFollowUps(input);
  let scratchpadRecovered = false;
  const inFlight = readScratchpadSourceState(input.store.db).in_flight;
  if (inFlight?.intent_id !== undefined) {
    const intent = readControlPlaneIntent(input.store.db, inFlight.intent_id);
    if (intent?.state === "failed") {
      markScratchpadRefreshFailed(input.store.db, {
        now: input.now,
        backoffUntil: new Date(input.now().getTime() + 60_000).toISOString(),
      });
      scratchpadRecovered = true;
    }
  }
  const recovered = compileCount > 0 || followUpCount > 0 || scratchpadRecovered;
  if (recovered)
    input.events.publish<QueryInvalidateEventPayload>({
      event_type: "query.invalidate",
      payload: { reason: "workspace_recovered" },
      invalidates: [{ kind: "all" }],
    });
  return recovered;
}
