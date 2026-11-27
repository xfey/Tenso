import type { ActivityProjection } from "@tutti/shared/schemas/api";

const CHAT_NOTICE_SUMMARY_LIMIT = 180;

function shortSummary(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= CHAT_NOTICE_SUMMARY_LIMIT) {
    return trimmed;
  }

  return `${trimmed.slice(0, CHAT_NOTICE_SUMMARY_LIMIT - 3)}...`;
}

export function defaultProcedureFailureSystemMessage(activity: ActivityProjection): string {
  const title = activity.title.trim().length === 0 ? "Procedure" : activity.title.trim();
  const summary = shortSummary(activity.summary);
  const diagnostic = ` Diagnostic ID: ${activity.workflow_ref ?? activity.activity_ref}`;
  if (summary.length === 0) {
    return `Procedure failed: ${title}.${diagnostic}`;
  }

  return `Procedure failed: ${title}. ${summary}${diagnostic}`;
}

function countNoun(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatStartupRecoverySummary(input: {
  interruptedRunCount: number;
  acceptedCheckpointRunCount: number;
  replayedRoundCount: number;
  interruptedCommandCount: number;
  staleReplayHintCount: number;
  recoveredTaskCompileCount: number;
  recoveredScratchpadRefreshCount: number;
}): string {
  const parts: string[] = [];
  if (input.acceptedCheckpointRunCount > 0) {
    parts.push(
      `${countNoun(input.acceptedCheckpointRunCount, "accepted Run checkpoint")} restored`,
    );
  }
  if (input.interruptedRunCount > 0) {
    parts.push(`${countNoun(input.interruptedRunCount, "stale Run")} marked failed`);
  }
  if (input.replayedRoundCount > 0) {
    parts.push(`${countNoun(input.replayedRoundCount, "sealed clarification round")} replayed`);
  }
  if (input.interruptedCommandCount > 0) {
    parts.push(`${countNoun(input.interruptedCommandCount, "in-progress command")} interrupted`);
  }
  if (input.staleReplayHintCount > 0) {
    parts.push(`${countNoun(input.staleReplayHintCount, "stale replay hint")} cleared`);
  }
  if (input.recoveredTaskCompileCount > 0) {
    parts.push(`${countNoun(input.recoveredTaskCompileCount, "Task Compile chain")} requeued`);
  }
  if (input.recoveredScratchpadRefreshCount > 0) {
    parts.push(
      `${countNoun(input.recoveredScratchpadRefreshCount, "Scratchpad refresh")} requeued`,
    );
  }
  return parts.length === 0
    ? "Startup recovery completed."
    : `Startup recovery completed: ${parts.join("; ")}.`;
}
