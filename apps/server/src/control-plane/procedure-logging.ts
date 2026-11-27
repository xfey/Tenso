import type { ActivityRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import type { WorkflowKind } from "@tutti/shared/domain";
import type { HostProjectStore } from "../store/index.js";
import type { ControlPlaneLogger } from "./types.js";
import { procedureExecutionErrorFields } from "../providers/error-diagnostics.js";
import { observeRuntime } from "../runtime-observation.js";
export { procedureExecutionErrorFields } from "../providers/error-diagnostics.js";

export function logProcedureExecutionError(input: {
  logger: ControlPlaneLogger | undefined;
  workflowKind: WorkflowKind;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  error: unknown;
  store?: HostProjectStore;
}): void {
  const facts = procedureExecutionErrorFields(input.error);
  if (input.store) {
    try {
      const now = new Date();
      input.store.db
        .prepare(
          `INSERT OR IGNORE INTO procedure_failure_diagnostics
        (activity_ref,workflow_ref,workflow_kind,facts_json,created_at) VALUES (?,?,?,?,?)`,
        )
        .run(
          input.activityRef,
          input.workflowRef,
          input.workflowKind,
          JSON.stringify(facts),
          now.toISOString(),
        );
      input.store.db
        .prepare(
          `DELETE FROM procedure_failure_diagnostics WHERE created_at < ? OR rowid NOT IN
        (SELECT rowid FROM procedure_failure_diagnostics ORDER BY rowid DESC LIMIT 1000)`,
        )
        .run(new Date(now.getTime() - 30 * 86400_000).toISOString());
    } catch {
      /* A diagnostic write must not replace the original failure. */
    }
  }
  observeRuntime(() =>
    input.logger?.info(
      {
        activity_ref: input.activityRef,
        workflow_ref: input.workflowRef,
        workflow_kind: input.workflowKind,
        ...facts,
      },
      "Procedure execution error",
    ),
  );
}

/** Save the primary failure before cleanup; keep it even if cleanup also fails. */
export function failProcedure(
  input: Parameters<typeof logProcedureExecutionError>[0] & { cleanup: () => void },
): never {
  logProcedureExecutionError(input);
  try {
    input.cleanup();
  } catch (cleanupError) {
    observeRuntime(() =>
      input.logger?.info(
        {
          activity_ref: input.activityRef,
          workflow_ref: input.workflowRef,
          ...procedureExecutionErrorFields(cleanupError),
        },
        "Procedure failure cleanup failed",
      ),
    );
  }
  throw input.error;
}
