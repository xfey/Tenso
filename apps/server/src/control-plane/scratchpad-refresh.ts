import type { ActivityRef, WorkflowInvocationRef } from "@tutti/shared/ids";
import type {
  MessageCreatedEventPayload,
  ScratchpadUpdatedEventPayload,
} from "@tutti/shared/schemas/api";

import {
  createMainChatAgentMessage,
  markScratchpadRefreshSucceeded,
  upsertScratchpadProjection,
  readMessageProjectionById,
} from "../collaboration-state/index.js";
import type { ScratchpadSourceCursorUpdate } from "../collaboration-state/scratchpad-source-state.js";
import type { ScratchpadSourceRefInput } from "../collaboration-state/types.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import type { HostProjectStore } from "../store/index.js";
import { withHostStoreTransaction } from "../store/index.js";
import type { CommunicationLanguageContext } from "../communication-language/index.js";
import { recordScratchpadLanguage } from "./communication-language.js";
import { mainChatInvalidates, scratchpadRefreshInvalidates } from "./invalidations.js";
import type { ScratchpadRefreshWorkflowOutput } from "./workflows/index.js";

export function applyScratchpadRefreshOutput(input: {
  store: HostProjectStore;
  events: WorkspaceEventBus;
  output: ScratchpadRefreshWorkflowOutput;
  workflowRef: WorkflowInvocationRef;
  activityRef: ActivityRef;
  cursorUpdate: ScratchpadSourceCursorUpdate;
  sourceRefs: ScratchpadSourceRefInput[];
  now: () => Date;
  languageContext?: CommunicationLanguageContext;
}) {
  const persistLanguage = () =>
    recordScratchpadLanguage(input.store.db, {
      ...(input.output.communication_language === undefined
        ? {}
        : { language: input.output.communication_language }),
      ...(input.languageContext === undefined ? {} : { context: input.languageContext }),
      sourceMessages: input.sourceRefs.flatMap((source) => {
        const message = readMessageProjectionById(input.store.db, source.message_id);
        return message === null ? [] : [message];
      }),
      activityRef: input.activityRef,
      snapshot: input.output.decision === "ready",
      now: input.now,
    });
  if (input.output.decision === "needs_human") {
    const request = input.output.request_payload.request;
    const message = withHostStoreTransaction(input.store.db, () => {
      persistLanguage();
      markScratchpadRefreshSucceeded(input.store.db, { ...input.cursorUpdate, now: input.now });
      return createMainChatAgentMessage(input.store.db, {
        body: request,
        refs: {
          workflow_ref: input.workflowRef,
          activity_ref: input.activityRef,
          scratchpad_source: "exclude",
        },
        now: input.now,
      });
    });
    input.events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: { message },
      invalidates: mainChatInvalidates(),
    });
    return {
      kind: "needs_human" as const,
      summary: input.output.request_payload.summary,
      result_anchor: { kind: "workflow" as const, workflow_ref: input.workflowRef },
    };
  }

  const snapshot = input.output.scratchpad_snapshot;
  const scratchpad = withHostStoreTransaction(input.store.db, () => {
    persistLanguage();
    const projection = upsertScratchpadProjection(input.store.db, {
      ...snapshot,
      source_refs: input.sourceRefs,
      updated_by_activity_ref: input.activityRef,
      now: input.now,
    });
    markScratchpadRefreshSucceeded(input.store.db, { ...input.cursorUpdate, now: input.now });
    return projection;
  });
  input.events.publish<ScratchpadUpdatedEventPayload>({
    event_type: "scratchpad.updated",
    payload: {
      scratchpad,
      activity_ref: input.activityRef,
    },
    invalidates: scratchpadRefreshInvalidates(),
  });

  return {
    kind: "completed" as const,
    summary: "Scratchpad refreshed.",
    result_anchor: { kind: "workflow" as const, workflow_ref: input.workflowRef },
  };
}
