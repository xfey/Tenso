import { procedureExecutionErrorFields } from "../providers/error-diagnostics.js";
import { linkChatRequestInvocation } from "./requests.js";
import {
  createEventRef,
  ID_PREFIXES,
  isPrefixedId,
  type ClarificationRoundRef,
  type MessageId,
  type ProjectId,
} from "@tutti/shared/ids";
import type {
  MessageCreatedEventPayload,
  MessageProjection,
  QueryInvalidationHint,
  OperationFailure,
} from "@tutti/shared/schemas/api";

import {
  createChatAssistantDiagnostics,
  type ChatAssistantLogger,
  type ChatInspectionBlocker,
} from "./diagnostics.js";
import type { ProviderInvocationProgressObserver } from "../providers/invocation-progress.js";
import {
  createClarificationRoundAgentMessage,
  createMainChatAgentMessage,
  readClarificationRoundMessagesWindow,
  readClarificationRoundProjection,
  readMainChatMessageWindow,
  readMainChatMessagesBeforeCursor,
  readMessageProjectionById,
} from "../collaboration-state/index.js";
import { renderLanguageAwarePrompt } from "../communication-language/prompt.js";
import { languageDiagnosticFields } from "../communication-language/index.js";
import { chatLanguageContext, chatLanguagePreference } from "./language-context.js";
import { noticeLocale } from "../communication-language/notice-locale.js";
import {
  withHostStoreTransaction,
  type HostProjectStore,
  type SqliteDatabase,
} from "../store/index.js";
import type { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
import {
  messageAuthorNameForModel,
  messageTextForModel,
  messageTextForTuttiMention,
} from "../collaboration-state/message-context.js";
import { externalReferenceMessageContext } from "../reference-access/message-context.js";
import { readExternalReferenceReadSources } from "../reference-access/read-evidence.js";
import { chatFailure, chatFailureMessage, classifyChatFailure } from "./failures.js";
import {
  countQueuedChatRequests,
  insertChatRequest,
  listRunningChatRequests,
  nextQueuedChatRequest,
  readChatRequest,
  updateChatRequest,
  type ChatRequestRecord,
} from "./requests.js";

const CHAT_ASSISTANT_CONTEXT_MESSAGE_LIMIT = 30;
const CHAT_ASSISTANT_ROUND_MESSAGE_LIMIT = 50;
const CHAT_ASSISTANT_ROUND_MAIN_CHAT_CONTEXT_LIMIT = 5;

export const CHAT_ASSISTANT_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answer"],
  properties: {
    answer: {
      type: "string",
      minLength: 1,
    },
  },
} as const;

export type ChatAssistantOutput = {
  answer: string;
};

export type ChatAssistantPromptInput = {
  prompt: string;
  onProgress?: ProviderInvocationProgressObserver;
};

export type ReadOnlyChatAssistantModel = {
  answer: (input: ChatAssistantPromptInput) => Promise<ChatAssistantOutput>;
};

export type ReadOnlyChatAssistantTriggerInput = {
  message: MessageProjection;
};

export type ReadOnlyChatAssistantEnqueueResult = {
  triggered: boolean;
};

export type ReadOnlyChatAssistantHandle = {
  register: (tx: SqliteDatabase, message: MessageProjection) => void;
  enqueue: (input: ReadOnlyChatAssistantTriggerInput) => ReadOnlyChatAssistantEnqueueResult;
  waitForIdle: () => Promise<void>;
  stopAccepting: () => void;
};

export type ReadOnlyChatAssistantOptions = {
  canStartWork?: () => boolean;
  logger?: ChatAssistantLogger;
  project: {
    project_id: ProjectId;
    display_name: string;
  };
  store: HostProjectStore;
  events: WorkspaceEventBus;
  workspaceRoot: string;
  model: ReadOnlyChatAssistantModel;
  promptsRoot?: string;
  onScratchpadSourceChanged?: (message: MessageProjection) => void;
  onAgentMessageCreated?: (input: {
    tx: SqliteDatabase;
    triggerMessage: MessageProjection;
    responseMessage: MessageProjection;
  }) => void | (() => void);
  waitForInspectionAvailability?: (
    onBlocked: (blocker: ChatInspectionBlocker) => void,
  ) => Promise<void>;
  onRequestsChanged?: () => void;
  maxQueuedMentions?: number;
  now?: () => Date;
};

type ChatAssistantCompactMessage = {
  source_role?: "operator";
  author_display_name?: string;
  text: string;
  external_reference_sources?: string[];
};

type ChatAssistantRoundMessage = ChatAssistantCompactMessage & {
  role: "human" | "assistant" | "system" | "operator";
  kind: MessageProjection["message_kind"];
};

type MainChatAssistantContext = {
  mode: "main_chat";
  project: {
    display_name: string;
  };
  trigger: ChatAssistantCompactMessage;
  recent_messages: ChatAssistantCompactMessage[];
};

type ClarificationRoundAssistantContext = {
  mode: "clarification_round";
  project: {
    display_name: string;
  };
  trigger: ChatAssistantCompactMessage;
  round_request: {
    title?: string;
    summary: string;
    request: string;
  };
  round_messages: ChatAssistantRoundMessage[];
  recent_main_chat_before_round: ChatAssistantCompactMessage[];
};

type ChatAssistantContext = MainChatAssistantContext | ClarificationRoundAssistantContext;

export function isChatAssistantOutput(value: unknown): value is ChatAssistantOutput {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { answer?: unknown }).answer === "string" &&
    (value as { answer: string }).answer.trim().length > 0
  );
}

export function containsTuttiMention(value: string): boolean {
  return /(^|[^\p{L}\p{N}_])@tenso(?=$|[^\p{L}\p{N}_-])/iu.test(value);
}

function mainChatMessageInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "messages", scope: "main_chat" }, { kind: "read_state" }, { kind: "bootstrap" }];
}

function normalizeAnswer(answer: string): string {
  return answer.trim();
}

function messageToContext(message: MessageProjection): ChatAssistantCompactMessage {
  const authorDisplayName = messageAuthorNameForModel(message);
  return {
    ...(message.refs?.development_operator === true ? { source_role: "operator" as const } : {}),
    ...(authorDisplayName === undefined || authorDisplayName === ""
      ? {}
      : { author_display_name: authorDisplayName }),
    text: messageTextForModel(message),
    ...externalReferenceMessageContext(message.refs),
  };
}

function messageRole(message: MessageProjection): ChatAssistantRoundMessage["role"] {
  if (message.author.kind === "system" && message.refs?.development_operator === true)
    return "operator";
  if (message.author.kind === "agent") {
    return "assistant";
  }
  if (message.author.kind === "human") {
    return "human";
  }

  return "system";
}

function roundMessagesToContext(messages: MessageProjection[]): ChatAssistantRoundMessage[] {
  const result: ChatAssistantRoundMessage[] = [];

  for (const message of messages) {
    const text = messageTextForModel(message);
    const authorDisplayName = messageAuthorNameForModel(message);
    result.push({
      role: messageRole(message),
      kind: message.message_kind,
      ...(authorDisplayName === undefined || authorDisplayName === ""
        ? {}
        : { author_display_name: authorDisplayName }),
      text,
      ...externalReferenceMessageContext(message.refs),
    });
  }

  return result;
}

export class ReadOnlyChatAssistant implements ReadOnlyChatAssistantHandle {
  private readonly idleWaiters = new Set<() => void>();
  private active: Promise<void> | null = null;
  private accepting = true;
  private readonly maxQueuedMentions: number;
  private recoveryTimer: ReturnType<typeof setInterval> | undefined;
  private started = false;
  private activeAttemptRef: string | undefined;
  private storageFailureReported = false;

  constructor(private readonly options: ReadOnlyChatAssistantOptions) {
    this.maxQueuedMentions = Math.max(1, options.maxQueuedMentions ?? 8);
  }

  /** Call once after Host recovery/transport wiring. No old messages are backfilled. */
  start(): void {
    if (this.started || !this.accepting) return;
    this.started = true;
    for (const row of listRunningChatRequests(this.options.store.db)) {
      if (row.attempt_ref === this.activeAttemptRef) continue;
      if (row.phase === "workspace_wait") {
        updateChatRequest(
          this.options.store.db,
          row,
          { status: "queued", phase: "queue" },
          this.now(),
        );
        continue;
      }
      const failure = chatFailure("host_restarted");
      const recovered = updateChatRequest(
        this.options.store.db,
        row,
        {
          status: "failed",
          phase: "settled",
          failure,
        },
        this.now(),
      );
      const message = readMessageProjectionById(
        this.options.store.db,
        row.trigger_message_id as MessageId,
      );
      if (recovered && message) {
        this.report(
          message,
          recovered,
        )({ stage: "failed", error_code: "host_restarted", diagnostic_id: failure.diagnostic_id });
        try {
          this.appendAssistantMessageForTrigger(
            message,
            chatFailureMessage(failure, recovered.notice_locale),
            recovered,
            failure,
          );
        } catch {
          this.report(message, recovered)({ stage: "failed", reason_code: "reply_failed" });
        }
      }
    }
    // A lost post-commit wake must not strand a durable queued request.
    this.recoveryTimer = setInterval(() => this.pump(), 1_000);
    this.recoveryTimer.unref?.();
    this.notifyRequestsChanged();
    this.pump();
  }

  register(tx: SqliteDatabase, message: MessageProjection): void {
    if (
      !this.accepting ||
      (message.author.kind !== "human" &&
        !(message.author.kind === "system" && message.refs?.development_operator === true)) ||
      !containsTuttiMention(messageTextForTuttiMention(message)) ||
      readChatRequest(tx, message.id) !== null
    )
      return;
    insertChatRequest(
      tx,
      message.id,
      this.now(),
      countQueuedChatRequests(tx) >= this.maxQueuedMentions
        ? chatFailure("chat_queue_full")
        : undefined,
      noticeLocale(chatLanguagePreference(tx, message)?.locale),
    );
  }

  private now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private report(message: MessageProjection, request: ChatRequestRecord) {
    return createChatAssistantDiagnostics({
      ...(this.options.logger === undefined ? {} : { logger: this.options.logger }),
      projectId: this.options.project.project_id,
      triggerMessageId: message.id,
      scope: message.scope.kind,
      requestRef: message.id,
      ...(request.attempt_ref === null ? {} : { attemptRef: request.attempt_ref }),
    });
  }

  enqueue(input: ReadOnlyChatAssistantTriggerInput): ReadOnlyChatAssistantEnqueueResult {
    if (!this.accepting) return { triggered: false };
    withHostStoreTransaction(this.options.store.db, (tx) => this.register(tx, input.message));
    const request = readChatRequest(this.options.store.db, input.message.id);
    if (request === null) return { triggered: false };
    if (
      request.status === "failed" &&
      request.response_message_id === null &&
      request.failure_json !== null
    ) {
      const report = this.report(input.message, request);
      const failure = JSON.parse(request.failure_json) as OperationFailure;
      report({
        stage: "failed",
        reason_code: failure.code === "chat_queue_full" ? "queue_full" : "reply_failed",
        diagnostic_id: failure.diagnostic_id,
      });
      try {
        this.appendAssistantMessageForTrigger(
          input.message,
          chatFailureMessage(failure, request.notice_locale),
          request,
          failure,
        );
      } catch {
        // The original message and failed request are already accepted.
        report({
          stage: "notification_failed",
          reason_code: "reply_failed",
          diagnostic_id: failure.diagnostic_id,
        });
      }
      return { triggered: true };
    }
    this.pump();
    return { triggered: true };
  }

  async waitForIdle(): Promise<void> {
    if (
      this.active === null &&
      (!this.accepting || nextQueuedChatRequest(this.options.store.db) === null)
    ) {
      return;
    }
    await new Promise<void>((resolve) => this.idleWaiters.add(resolve));
  }

  stopAccepting(): void {
    if (!this.accepting) {
      return;
    }
    this.accepting = false;
    if (this.recoveryTimer !== undefined) clearInterval(this.recoveryTimer);
    this.resolveIdleIfNeeded();
  }

  private pump(): void {
    try {
      this.pumpNext();
      this.storageFailureReported = false;
    } catch {
      this.reportStorageFailure();
    }
  }

  private reportStorageFailure(): void {
    if (this.storageFailureReported) return;
    this.storageFailureReported = true;
    try {
      this.options.logger?.warn(
        {
          project_id: this.options.project.project_id,
          stage: "queue_storage_failed",
          diagnostic_id: createEventRef(),
        },
        "Chat request queue storage unavailable",
      );
    } catch {
      /* Diagnostics cannot replace durable recovery. */
    }
  }

  private pumpNext(): void {
    if (this.active !== null || this.options.canStartWork?.() === false) return;
    if (!this.accepting) {
      this.resolveIdleIfNeeded();
      return;
    }
    const pending = nextQueuedChatRequest(this.options.store.db);
    if (pending === null) {
      this.resolveIdleIfNeeded();
      return;
    }
    const request = updateChatRequest(
      this.options.store.db,
      pending,
      {
        status: "running",
        phase: "workspace_wait",
        attemptRef: createEventRef(),
      },
      this.now(),
    );
    if (request === null) return;
    this.notifyRequestsChanged();
    this.activeAttemptRef = request.attempt_ref!;
    const message = readMessageProjectionById(
      this.options.store.db,
      request.trigger_message_id as MessageId,
    );
    if (message === null) throw new Error("chat_request_source_missing");
    const report = this.report(message, request);
    report({
      stage: "queued",
      queue_wait_ms: Math.max(0, Date.parse(this.now()) - Date.parse(request.created_at)),
    });
    const task = this.respond(message, request, report).catch(() => {
      // Do not overwrite a committed success when only notification delivery failed.
      try {
        const current = readChatRequest(this.options.store.db, message.id);
        if (current?.status === "running" && current.attempt_ref === request.attempt_ref) {
          const failure = chatFailure("chat_reply_persistence_failed", request.attempt_ref!);
          updateChatRequest(
            this.options.store.db,
            current,
            {
              status: "failed",
              phase: "settled",
              failure,
            },
            this.now(),
          );
          report({
            stage: "failed",
            reason_code: "reply_failed",
            error_code: "chat_reply_persistence_failed",
            diagnostic_id: failure.diagnostic_id,
          });
        } else if (
          current !== null &&
          current.response_message_id !== null &&
          current.attempt_ref === request.attempt_ref
        ) {
          report({ stage: "notification_failed", reason_code: "reply_failed" });
        } else {
          report({ stage: "skipped", reason_code: "request_changed" });
        }
      } catch {
        this.reportStorageFailure();
      }
    });
    this.active = task;
    void task.finally(() => {
      if (this.active === task) {
        this.active = null;
        this.activeAttemptRef = undefined;
        this.notifyRequestsChanged();
        this.pump();
      }
    });
  }

  private notifyRequestsChanged(): void {
    try {
      this.options.onRequestsChanged?.();
    } catch {
      // Maintenance wake failure cannot change a committed Chat request/reply.
      try {
        this.options.logger?.warn(
          {
            project_id: this.options.project.project_id,
            stage: "maintenance_notification_failed",
            diagnostic_id: createEventRef(),
          },
          "Chat maintenance notification failed",
        );
      } catch {
        /* Diagnostics cannot replace durable recovery. */
      }
    }
  }

  private resolveIdleIfNeeded(): void {
    if (
      this.active !== null ||
      (this.accepting && nextQueuedChatRequest(this.options.store.db) !== null)
    ) {
      return;
    }
    for (const resolve of this.idleWaiters) {
      resolve();
    }
    this.idleWaiters.clear();
  }

  private buildMainChatContext(triggerMessage: MessageProjection): MainChatAssistantContext {
    return {
      mode: "main_chat",
      project: {
        display_name: this.options.project.display_name,
      },
      trigger: messageToContext(triggerMessage),
      recent_messages: readMainChatMessageWindow(this.options.store.db, {
        limit: CHAT_ASSISTANT_CONTEXT_MESSAGE_LIMIT,
      }).items.map(messageToContext),
    };
  }

  private buildClarificationRoundContext(
    triggerMessage: MessageProjection,
    roundId: ClarificationRoundRef,
  ): ClarificationRoundAssistantContext | null {
    const round = readClarificationRoundProjection(this.options.store.db, roundId);
    if (round === null) {
      return null;
    }

    const messages = readClarificationRoundMessagesWindow(this.options.store.db, roundId, {
      anchor: "latest",
      limit: CHAT_ASSISTANT_ROUND_MESSAGE_LIMIT,
    });
    const cardMessage = readMessageProjectionById(
      this.options.store.db,
      round.card_message_id as MessageId,
    );
    const recentMainChatBeforeRound =
      cardMessage === null
        ? []
        : readMainChatMessagesBeforeCursor(this.options.store.db, {
            before_created_at: cardMessage.created_at,
            before_id: cardMessage.id as MessageId,
            limit: CHAT_ASSISTANT_ROUND_MAIN_CHAT_CONTEXT_LIMIT,
          }).map(messageToContext);
    return {
      mode: "clarification_round",
      project: {
        display_name: this.options.project.display_name,
      },
      trigger: messageToContext(triggerMessage),
      round_request: {
        ...(round.request_payload.title === undefined
          ? {}
          : { title: round.request_payload.title }),
        summary: round.request_payload.summary,
        request: round.request_payload.request,
      },
      round_messages: roundMessagesToContext(messages?.items ?? []),
      recent_main_chat_before_round: recentMainChatBeforeRound,
    };
  }

  private buildContext(triggerMessage: MessageProjection): ChatAssistantContext | null {
    if (triggerMessage.scope.kind === "clarification_round") {
      return this.buildClarificationRoundContext(
        triggerMessage,
        triggerMessage.scope.clarification_round_ref as ClarificationRoundRef,
      );
    }

    return this.buildMainChatContext(triggerMessage);
  }

  private renderPrompt(
    triggerMessage: MessageProjection,
    report: ReturnType<typeof createChatAssistantDiagnostics>,
  ): string | null {
    const context = this.buildContext(triggerMessage);
    if (context === null) {
      return null;
    }

    const language = chatLanguageContext(this.options.store.db, triggerMessage, {
      mainChat: CHAT_ASSISTANT_CONTEXT_MESSAGE_LIMIT,
      round: CHAT_ASSISTANT_ROUND_MESSAGE_LIMIT,
    });
    report({ stage: "language_context", ...languageDiagnosticFields(language) });
    return renderLanguageAwarePrompt(
      {
        templateKey: "chat.assistant",
        ...(this.options.promptsRoot === undefined
          ? {}
          : { promptsRoot: this.options.promptsRoot }),
        variables: {
          assistant_context_json: context,
        },
      },
      language,
    );
  }

  private appendMainChatAssistantMessage(
    triggerMessage: MessageProjection,
    body: string,
    request: ChatRequestRecord,
    failure: OperationFailure | undefined,
    refs?: MessageProjection["refs"],
  ): void {
    let afterCommit: (() => void) | undefined;
    const message = withHostStoreTransaction(this.options.store.db, (tx) => {
      const responseMessage = createMainChatAgentMessage(tx, {
        body,
        ...(refs === undefined ? {} : { refs }),
        ...(this.options.now === undefined ? {} : { now: this.options.now }),
      });
      const callback = this.options.onAgentMessageCreated?.({
        tx,
        triggerMessage,
        responseMessage,
      });
      if (typeof callback === "function") {
        afterCommit = callback;
      }
      this.recordReply(tx, request, responseMessage.id, failure);
      return responseMessage;
    });
    afterCommit?.();
    this.options.events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: {
        message,
      },
      invalidates: mainChatMessageInvalidates(),
    });
    if (refs?.scratchpad_source !== "exclude") {
      this.options.onScratchpadSourceChanged?.(message);
    }
  }

  private appendClarificationRoundAssistantMessage(input: {
    triggerMessage: MessageProjection;
    roundId: ClarificationRoundRef;
    body: string;
    request: ChatRequestRecord;
    failure?: OperationFailure;
    refs?: MessageProjection["refs"];
  }): void {
    const round = readClarificationRoundProjection(this.options.store.db, input.roundId);
    let afterCommit: (() => void) | undefined;
    const message = withHostStoreTransaction(this.options.store.db, (tx) => {
      const responseMessage = createClarificationRoundAgentMessage(tx, {
        round_id: input.roundId,
        body: input.body,
        ...(input.refs === undefined ? {} : { refs: input.refs }),
        ...(this.options.now === undefined ? {} : { now: this.options.now }),
      });
      const callback = this.options.onAgentMessageCreated?.({
        tx,
        triggerMessage: input.triggerMessage,
        responseMessage,
      });
      if (typeof callback === "function") afterCommit = callback;
      this.recordReply(tx, input.request, responseMessage.id, input.failure);
      return responseMessage;
    });
    afterCommit?.();
    const invalidates: QueryInvalidationHint[] = [
      {
        kind: "clarification",
        round_id: input.roundId,
        ...(round === null ? {} : { thread_id: round.thread_id }),
      },
      { kind: "messages", scope: "clarification_round", round_id: input.roundId },
      { kind: "messages", scope: "main_chat" },
      { kind: "read_state" },
      { kind: "bootstrap" },
    ];
    this.options.events.publish<MessageCreatedEventPayload>({
      event_type: "message.created",
      payload: {
        message,
      },
      invalidates,
    });
  }

  private appendAssistantMessageForTrigger(
    triggerMessage: MessageProjection,
    body: string,
    request: ChatRequestRecord,
    failure?: OperationFailure,
    refs?: MessageProjection["refs"],
  ): void {
    if (failure !== undefined) refs = { ...refs, scratchpad_source: "exclude" };
    if (triggerMessage.scope.kind === "clarification_round") {
      this.appendClarificationRoundAssistantMessage({
        triggerMessage,
        roundId: triggerMessage.scope.clarification_round_ref as ClarificationRoundRef,
        body,
        request,
        ...(failure === undefined ? {} : { failure }),
        ...(refs === undefined ? {} : { refs }),
      });
      return;
    }

    this.appendMainChatAssistantMessage(triggerMessage, body, request, failure, refs);
  }

  private recordReply(
    tx: SqliteDatabase,
    request: ChatRequestRecord,
    messageId: string,
    failure?: OperationFailure,
  ): void {
    if (
      !updateChatRequest(
        tx,
        request,
        {
          status: failure ? "failed" : "succeeded",
          phase: "settled",
          responseMessageId: messageId,
          ...(failure === undefined ? {} : { failure }),
        },
        this.now(),
      )
    )
      throw new Error("chat_request_changed");
  }

  private async respond(
    triggerMessage: MessageProjection,
    request: ChatRequestRecord,
    report: ReturnType<typeof createChatAssistantDiagnostics>,
  ): Promise<void> {
    let answer: string;
    let invocationRef: string | undefined;
    let readSources: string[] = [];
    try {
      report({ stage: "inspection_wait" });
      await this.options.waitForInspectionAvailability?.((blocker) =>
        report({ stage: "inspection_blocked", ...blocker }),
      );
      if (!this.accepting) {
        updateChatRequest(
          this.options.store.db,
          request,
          { status: "queued", phase: "queue" },
          this.now(),
        );
        return;
      }
      const prompt = this.renderPrompt(triggerMessage, report);
      if (prompt === null) {
        report({ stage: "skipped", reason_code: "context_unavailable" });
        updateChatRequest(
          this.options.store.db,
          request,
          {
            status: "failed",
            phase: "settled",
            failure: chatFailure("chat_context_unavailable", request.attempt_ref!),
          },
          this.now(),
        );
        return;
      }
      const executing = updateChatRequest(
        this.options.store.db,
        request,
        {
          status: "running",
          phase: "answer",
        },
        this.now(),
      );
      if (executing === null) return;
      request = executing;
      report({ stage: "model_requested" });
      const output = await this.options.model.answer({
        prompt,
        onProgress: (event) => {
          if (event.stage === "context_ready") {
            if (
              typeof event.invocation_ref === "string" &&
              isPrefixedId(event.invocation_ref, ID_PREFIXES.event)
            ) {
              invocationRef = event.invocation_ref;
              try {
                linkChatRequestInvocation(this.options.store.db, request, invocationRef);
              } catch {
                report({ stage: "notification_failed" });
              }
            }
          }
          report(event);
        },
      });
      answer = normalizeAnswer(output.answer);
      if (invocationRef !== undefined) {
        readSources = readExternalReferenceReadSources(this.options.store.db, invocationRef);
      }
    } catch (error) {
      const failure = classifyChatFailure(error, request.attempt_ref!);
      report({
        stage: "failed",
        reason_code: "answer_failed",
        ...procedureExecutionErrorFields(error),
        error_code: failure.code,
        diagnostic_id: failure.diagnostic_id,
      });
      this.appendAssistantMessageForTrigger(
        triggerMessage,
        chatFailureMessage(failure, request.notice_locale),
        request,
        failure,
      );
      report({ stage: "reply_persisted" });
      return;
    }
    // Persistence/outbound-hook failure must not retry by creating a second reply.
    this.appendAssistantMessageForTrigger(
      triggerMessage,
      answer,
      request,
      undefined,
      readSources.length === 0 ? undefined : { external_reference_reads: readSources },
    );
    report({ stage: "reply_persisted", reference_source_count: readSources.length });
  }
}
