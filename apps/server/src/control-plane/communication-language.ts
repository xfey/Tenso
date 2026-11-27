import type { MessageProjection } from "@tutti/shared/schemas/api";
import type { MessageId } from "@tutti/shared/ids";
import { readMessageProjectionById } from "../collaboration-state/index.js";
import type { SqliteDatabase } from "../store/index.js";
import {
  createLanguageContext,
  languageDecisionMatchesContext,
  languageDiagnosticFields,
  messageLanguageEvidence,
  type CommunicationLanguageContext,
  type LanguageDecision,
  type LanguageEvidenceMessage,
} from "../communication-language/index.js";
import {
  readCommunicationLanguage,
  writeCommunicationLanguage,
  type LanguageOwner,
} from "../collaboration-state/communication-language.js";

export { messageLanguageEvidence } from "../communication-language/index.js";

export function sourceLanguageEvidence(
  db: SqliteDatabase,
  sources: readonly { message_id: string }[],
) {
  return sources.flatMap((source) => {
    const message = readMessageProjectionById(db, source.message_id as MessageId);
    return message === null ? [] : [messageLanguageEvidence(message)];
  });
}

export function projectLanguageContext(
  db: SqliteDatabase,
  scope: CommunicationLanguageContext["scope"],
  messages: readonly LanguageEvidenceMessage[] = [],
): CommunicationLanguageContext {
  return createLanguageContext({ scope, inherited: readCommunicationLanguage(db), messages });
}

export function workflowLanguageContext(
  db: SqliteDatabase,
  input: {
    workflowRef: string;
    taskId?: string;
    sources: readonly LanguageEvidenceMessage[];
    answers?: readonly LanguageEvidenceMessage[];
  },
): CommunicationLanguageContext {
  const inherited =
    (input.taskId === undefined
      ? null
      : readCommunicationLanguage(db, { kind: "task", ref: input.taskId })) ??
    readCommunicationLanguage(db, { kind: "workflow", ref: input.workflowRef });
  return createLanguageContext({
    scope: "workflow",
    inherited,
    pinned: inherited !== null,
    messages:
      inherited === null ? [...input.sources, ...(input.answers ?? [])] : (input.answers ?? []),
  });
}

export function recordWorkflowLanguage(
  db: SqliteDatabase,
  input: {
    owner: LanguageOwner;
    language?: LanguageDecision;
    activityRef: string;
    now: () => Date;
  },
): void {
  if (input.language === undefined) return;
  writeCommunicationLanguage(db, { ...input, language: input.language });
}

export function recordScratchpadLanguage(
  db: SqliteDatabase,
  input: {
    language?: LanguageDecision;
    context?: CommunicationLanguageContext;
    sourceMessages: readonly MessageProjection[];
    activityRef: string;
    snapshot: boolean;
    now: () => Date;
  },
): void {
  if (input.language === undefined || input.context === undefined) return;
  if (!languageDecisionMatchesContext(input.language, input.context)) {
    throw new Error("communication_language_decision_invalid");
  }
  if (input.snapshot)
    recordWorkflowLanguage(db, {
      owner: { kind: "scratchpad", ref: "current" },
      ...input,
    });
  const decision = input.language;
  const evidence =
    decision.evidence_index === null ? undefined : input.context.evidence[decision.evidence_index];
  const latestHuman = input.sourceMessages
    .filter(
      (message) =>
        message.author.kind === "human" && messageLanguageEvidence(message).text.trim() !== "",
    )
    .at(-1);
  if (evidence?.role !== "human" || latestHuman === undefined) return;
  writeCommunicationLanguage(db, {
    owner: { kind: "project", ref: "current" },
    language: decision,
    activityRef: input.activityRef,
    sourceCursor: { message_id: latestHuman.id, created_at: latestHuman.created_at },
    now: input.now,
  });
}

export function logLanguageContext(
  logger: { info: (fields: Record<string, unknown>, message: string) => void } | undefined,
  context: CommunicationLanguageContext,
  anchors: Record<string, string>,
  decision?: LanguageDecision,
): void {
  try {
    logger?.info(
      {
        ...anchors,
        ...languageDiagnosticFields(context),
        language_phase: decision === undefined ? "prepared" : "selected",
        ...(decision === undefined
          ? {}
          : { language_locale: decision.locale, language_basis: decision.basis }),
      },
      "Communication language context",
    );
  } catch {
    /* Diagnostics must not replace the result. */
  }
}
