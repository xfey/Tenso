import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import type {
  MessageProjection,
  ScratchpadProjection,
  ScratchpadReceiptProjection,
} from "@tutti/api-client";

import { formatScratchpadUpdatedAt } from "./format.js";
import type {
  ScratchpadPageView,
  ScratchpadSectionView,
  ScratchpadView,
} from "./workspace-types.js";

type ScratchpadSnapshotLike = Pick<
  ScratchpadProjection,
  "topic" | "background_summary" | "current_consensus" | "open_questions" | "task_changes"
>;

function scratchpadHasSubmitContent(scratchpad: ScratchpadProjection): boolean {
  if (scratchpad.state !== "ready") {
    return false;
  }

  return [
    scratchpad.topic,
    scratchpad.background_summary,
    ...scratchpad.current_consensus,
    ...scratchpad.open_questions,
    ...scratchpad.task_changes,
  ].some((item) => item.trim().length > 0);
}

function formatScratchpadTaskChanges(taskChanges: string[]): string | undefined {
  const text = taskChanges
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .join("; ");

  return text.length === 0 ? undefined : text;
}

function mapScratchpadSections(
  snapshot: ScratchpadSnapshotLike,
  t: UiTranslator = englishText,
): ScratchpadSectionView[] {
  return [
    {
      id: "scratchpad-confirmed",
      label: t("CONFIRMED"),
      rows: snapshot.current_consensus.map((text) => ({ kind: "confirmed" as const, text })),
    },
    {
      id: "scratchpad-questions",
      label: t("FOR CONSIDERATION"),
      rows: snapshot.open_questions.map((text) => ({ kind: "question" as const, text })),
    },
  ].filter((section) => section.rows.length > 0);
}

function mapScratchpadReadyPage(
  scratchpad: ScratchpadProjection,
  t: UiTranslator = englishText,
): ScratchpadPageView {
  const footerNote = formatScratchpadTaskChanges(scratchpad.task_changes);
  return {
    key: `current:${scratchpad.updated_at ?? "unknown"}`,
    title: scratchpad.topic || t("Current Scratchpad"),
    summary: scratchpad.background_summary || t("No background summary"),
    submitAvailable: scratchpadHasSubmitContent(scratchpad),
    sections: mapScratchpadSections(scratchpad, t),
    ...(scratchpad.updated_at === undefined
      ? {}
      : { updatedLabel: formatScratchpadUpdatedAt(scratchpad.updated_at, undefined, t) }),
    ...(footerNote === undefined ? {} : { footerNote: { text: footerNote, tone: "neutral" } }),
  };
}

function mapScratchpadSubmittedCurrentPage(
  scratchpad: ScratchpadProjection,
  t: UiTranslator = englishText,
): ScratchpadPageView {
  return {
    key: `submitted:${scratchpad.submitted_by_workflow_ref ?? scratchpad.submitted_at ?? "current"}`,
    title: scratchpad.topic || t("Current Scratchpad"),
    summary: scratchpad.background_summary || t("No background summary"),
    submitAvailable: false,
    sections: mapScratchpadSections(scratchpad, t),
    submitted: true,
    updatedLabelPrefix: t("Submitted"),
    ...(scratchpad.submitted_at === undefined
      ? scratchpad.updated_at === undefined
        ? {}
        : { updatedLabel: formatScratchpadUpdatedAt(scratchpad.updated_at, undefined, t) }
      : { updatedLabel: formatScratchpadUpdatedAt(scratchpad.submitted_at, undefined, t) }),
  };
}

function mapScratchpadReceiptPage(
  receipt: ScratchpadReceiptProjection,
  t: UiTranslator = englishText,
): ScratchpadPageView {
  return {
    key: `receipt:${receipt.workflow_ref}`,
    title: receipt.topic || t("Current Scratchpad"),
    summary: receipt.background_summary || t("No background summary"),
    submitAvailable: false,
    sections: mapScratchpadSections(receipt, t),
    submitted: true,
    updatedLabelPrefix: t("Submitted"),
    updatedLabel: formatScratchpadUpdatedAt(receipt.submitted_at, undefined, t),
    ...(receipt.compiled_tasks === undefined || receipt.compiled_tasks.length === 0
      ? {}
      : {
          compiledTasks: receipt.compiled_tasks.map((task) => ({
            taskId: task.task_id,
            title: task.title,
            moduleName: task.module_name,
            status: task.status,
          })),
        }),
  };
}

function mapChronologicalReceiptPages(
  receipts: ScratchpadReceiptProjection[],
  t: UiTranslator = englishText,
): ScratchpadPageView[] {
  return [...receipts].reverse().map((receipt) => mapScratchpadReceiptPage(receipt, t));
}

function mapScratchpadPages(
  scratchpad: ScratchpadProjection,
  t: UiTranslator = englishText,
): ScratchpadPageView[] {
  const receiptPages = mapChronologicalReceiptPages(scratchpad.receipts, t);

  if (scratchpad.state === "ready") {
    return [...receiptPages, mapScratchpadReadyPage(scratchpad, t)];
  }

  if (scratchpad.state === "submitted") {
    return receiptPages.length === 0
      ? [mapScratchpadSubmittedCurrentPage(scratchpad, t)]
      : receiptPages;
  }

  return receiptPages;
}

export function shouldUseMainChatMessageAsScratchpadSource(message: MessageProjection): boolean {
  const explicitSource = message.refs?.scratchpad_source;
  if (explicitSource !== undefined) {
    return explicitSource === "include";
  }

  if (message.scope.kind !== "main_chat") {
    return false;
  }

  if (message.message_kind === "user_text" && message.author.kind === "human") {
    return true;
  }

  if (message.message_kind === "agent_text" && message.author.kind === "agent") {
    return message.refs?.workflow_ref === undefined && message.refs?.activity_ref === undefined;
  }

  return false;
}

export function hasScratchpadUpdateSourceMessages(
  scratchpad: ScratchpadProjection,
  messages: MessageProjection[],
): boolean {
  const updatedAt =
    scratchpad.updated_at ??
    (scratchpad.state === "submitted" ? scratchpad.submitted_at : undefined);
  return messages.some((message) => {
    if (!shouldUseMainChatMessageAsScratchpadSource(message)) {
      return false;
    }

    return updatedAt === undefined || message.created_at > updatedAt;
  });
}

function mapScratchpadContent(
  scratchpad: ScratchpadProjection,
  sourceMessages: MessageProjection[] = [],
  t: UiTranslator = englishText,
): ScratchpadView {
  const hasPendingSourceMessages = hasScratchpadUpdateSourceMessages(scratchpad, sourceMessages);
  const mappedPages = mapScratchpadPages(scratchpad, t);
  const pages = hasPendingSourceMessages
    ? mappedPages.map((page, index) =>
        index === mappedPages.length - 1 ? { ...page, submitAvailable: true } : page,
      )
    : mappedPages;
  if (pages.length > 0) {
    const latestPage = pages[pages.length - 1];
    if (latestPage === undefined) {
      throw new Error("Scratchpad pages unexpectedly empty");
    }
    return {
      title: latestPage.title,
      summary: latestPage.summary,
      submitAvailable: latestPage.submitAvailable,
      sections: latestPage.sections,
      ...(latestPage.updatedLabel === undefined ? {} : { updatedLabel: latestPage.updatedLabel }),
      ...(latestPage.updatedLabelPrefix === undefined
        ? {}
        : { updatedLabelPrefix: latestPage.updatedLabelPrefix }),
      ...(latestPage.footerNote === undefined ? {} : { footerNote: latestPage.footerNote }),
      pages,
    };
  }

  if (scratchpad.state !== "ready") {
    return {
      title: t("Current Scratchpad"),
      summary: t("Scratchpad empty. Discuss your ideas together."),
      sections: [],
      submitAvailable: hasPendingSourceMessages,
    };
  }

  const readyPage = mapScratchpadReadyPage(scratchpad, t);
  return {
    ...readyPage,
    submitAvailable: readyPage.submitAvailable || hasPendingSourceMessages,
  };
}

/** Status belongs to the current page; historical receipts retain their original notes. */
export function mapScratchpad(
  scratchpad: ScratchpadProjection,
  sourceMessages: MessageProjection[] = [],
  statusNote?: string,
  t: UiTranslator = englishText,
): ScratchpadView {
  const view = mapScratchpadContent(scratchpad, sourceMessages, t);
  if (statusNote === undefined) return view;
  const footerNote = { text: statusNote, tone: "neutral" as const };
  return {
    ...view,
    footerNote,
    ...(view.pages === undefined
      ? {}
      : {
          pages: view.pages.map((page, index) =>
            index === view.pages!.length - 1 ? { ...page, footerNote } : page,
          ),
        }),
  };
}
