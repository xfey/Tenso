import { useUiText } from "../failure-notice.js";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ClipboardEvent,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { cn, isImeEvent } from "../../utils/index.js";

const mentionPattern = /(^|[^\p{L}\p{N}_])(@[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,63})/giu;
const mentionHandleInvalidPattern = /[^\p{L}\p{N}_.-]/gu;
const mentionHandleFragmentPattern = /^[\p{L}\p{N}_.-]*$/u;
const mentionBoundaryPattern = /[\p{L}\p{N}_]/u;

export type MentionOption = {
  id: string;
  label: string;
  handle?: string;
};

type NormalizedMentionOption = {
  id: string;
  label: string;
  handle: string;
  search: string;
};

type ActiveMention = {
  start: number;
  end: number;
  query: string;
};

type MentionInputControl = HTMLDivElement;

type MentionRange = {
  start: number;
  end: number;
  value: string;
};

type PlainInsertSeed = {
  data: string;
  start: number;
  end: number;
  valueBefore: string;
  createdAt: number;
};

type CompositionSeed = PlainInsertSeed & {
  finalData?: string;
};

type MentionTextPart =
  | {
      kind: "text";
      value: string;
    }
  | {
      kind: "mention";
      value: string;
      start: number;
      end: number;
    };

function normalizeMentionHandle(value: string): string | null {
  const handle = value
    .trim()
    .replace(/^@+/u, "")
    .replace(/\s+/gu, "")
    .replace(mentionHandleInvalidPattern, "");

  return handle === "" ? null : handle;
}

function normalizeMentionOptions(options: MentionOption[] | undefined): NormalizedMentionOption[] {
  const seen = new Set<string>();
  const normalized: NormalizedMentionOption[] = [];

  for (const option of options ?? []) {
    const label = option.label.trim();
    const handle = normalizeMentionHandle(option.handle ?? label);
    if (label === "" || handle === null) {
      continue;
    }

    const key = handle.toLocaleLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    normalized.push({
      id: option.id,
      label,
      handle,
      search: `${label} ${handle}`.toLocaleLowerCase(),
    });
  }

  return normalized;
}

function findActiveMention(value: string, caret: number): ActiveMention | null {
  if (caret < 0) {
    return null;
  }

  const beforeCaret = value.slice(0, caret);
  const mentionStart = beforeCaret.lastIndexOf("@");
  if (mentionStart === -1) {
    return null;
  }

  const previousChar = mentionStart === 0 ? "" : (value[mentionStart - 1] ?? "");
  if (previousChar !== "" && mentionBoundaryPattern.test(previousChar)) {
    return null;
  }

  const query = beforeCaret.slice(mentionStart + 1);
  if (!mentionHandleFragmentPattern.test(query)) {
    return null;
  }

  return { start: mentionStart, end: caret, query };
}

function splitMentionText(value: string, excludedRange?: ActiveMention | null): MentionTextPart[] {
  const parts: MentionTextPart[] = [];
  let lastIndex = 0;

  for (const match of value.matchAll(mentionPattern)) {
    const fullMatch = match[0] ?? "";
    const prefix = match[1] ?? "";
    const mention = match[2];
    if (mention === undefined) {
      continue;
    }

    const matchStart = match.index ?? 0;
    const mentionStart = matchStart + prefix.length;
    const mentionEnd = matchStart + fullMatch.length;
    const excluded =
      excludedRange !== undefined &&
      excludedRange !== null &&
      mentionStart >= excludedRange.start &&
      mentionStart < excludedRange.end;
    if (mentionStart > lastIndex) {
      parts.push({ kind: "text", value: value.slice(lastIndex, mentionStart) });
    }

    if (excluded) {
      parts.push({ kind: "text", value: mention });
    } else {
      parts.push({ kind: "mention", value: mention, start: mentionStart, end: mentionEnd });
    }
    lastIndex = mentionEnd;
  }

  if (lastIndex < value.length) {
    parts.push({ kind: "text", value: value.slice(lastIndex) });
  }

  return parts.length === 0 ? [{ kind: "text", value }] : parts;
}

function mentionRanges(value: string): MentionRange[] {
  return splitMentionText(value)
    .filter(
      (part): part is Extract<MentionTextPart, { kind: "mention" }> => part.kind === "mention",
    )
    .map((part) => ({ start: part.start, end: part.end, value: part.value }));
}

function renderMentionText(value: string): ReactNode[] {
  return splitMentionText(value).map((part, index) =>
    part.kind === "mention" ? (
      <span className="message-mention" contentEditable={false} key={`mention-${index}`}>
        {part.value}
      </span>
    ) : (
      <Fragment key={`text-${index}`}>{part.value}</Fragment>
    ),
  );
}

function editorPartsSignature(parts: MentionTextPart[]): string {
  return parts
    .map((part) =>
      part.kind === "mention"
        ? `mention:${part.start}:${part.end}:${part.value}`
        : `text:${part.value}`,
    )
    .join("\u0000");
}

function hasMentionParts(parts: MentionTextPart[]): boolean {
  return parts.some((part) => part.kind === "mention");
}

function renderEditorParts(editor: HTMLDivElement, parts: MentionTextPart[]) {
  const fragment = editor.ownerDocument.createDocumentFragment();
  let lastTextValue = "";

  for (const part of parts) {
    if (part.value === "") {
      continue;
    }

    if (part.kind === "mention") {
      const token = editor.ownerDocument.createElement("span");
      token.className = "message-mention mention-input-token";
      token.contentEditable = "false";
      token.dataset.mentionValue = part.value;
      token.textContent = part.value;
      fragment.appendChild(token);
      lastTextValue = part.value;
      continue;
    }

    fragment.appendChild(editor.ownerDocument.createTextNode(part.value));
    lastTextValue = part.value;
  }

  if (lastTextValue.endsWith("\n")) {
    const trailingBreak = editor.ownerDocument.createElement("br");
    trailingBreak.dataset.trailingLineBreak = "true";
    fragment.appendChild(trailingBreak);
  }

  editor.replaceChildren(fragment);
}

function eventIsComposing(event: { nativeEvent: Event }): boolean {
  return isImeEvent(event.nativeEvent as Event & { isComposing?: boolean; keyCode?: number });
}

function inputEventDetail(event: { nativeEvent: Event }): {
  data: string | null;
  inputType: string;
} {
  const inputEvent = event.nativeEvent as Event & { data?: string | null; inputType?: string };
  return {
    data: typeof inputEvent.data === "string" ? inputEvent.data : null,
    inputType: inputEvent.inputType ?? "",
  };
}

function isPotentialImeSeed(data: string | null): data is string {
  return data !== null && /^[A-Za-z]$/u.test(data);
}

export function renderMentionChildren(children: ReactNode): ReactNode {
  if (typeof children === "string") {
    return renderMentionText(children);
  }
  if (Array.isArray(children)) {
    const childNodes = children as ReactNode[];
    return childNodes.map((child, index) => (
      <Fragment key={index}>{renderMentionChildren(child)}</Fragment>
    ));
  }

  return children;
}

export type MentionTextProps = {
  children: string;
};

export function MentionText({ children }: MentionTextProps) {
  return <>{renderMentionText(children)}</>;
}

type MentionInputProps = Omit<
  ComponentPropsWithoutRef<"div">,
  | "children"
  | "onBlur"
  | "onChange"
  | "onClick"
  | "onFocus"
  | "onKeyDown"
  | "onKeyUp"
  | "onScroll"
  | "onSelect"
  | "value"
> & {
  value: string;
  type?: ComponentPropsWithoutRef<"input">["type"];
  placeholder?: string;
  disabled?: boolean;
  multiline?: boolean;
  maxRows?: number;
  submitOnEnter?: boolean;
  mentionRequestKey?: number;
  menuPortalTargetRef?: RefObject<HTMLElement | null>;
  mentionOptions?: MentionOption[];
  onValueChange: (value: string) => void;
  onBlur?: (event: FocusEvent<MentionInputControl>) => void;
  onClick?: (event: MouseEvent<MentionInputControl>) => void;
  onFocus?: (event: FocusEvent<MentionInputControl>) => void;
  onKeyDown?: (event: KeyboardEvent<MentionInputControl>) => void;
  onKeyUp?: (event: KeyboardEvent<MentionInputControl>) => void;
};

export function MentionInput({
  value,
  multiline = false,
  maxRows = 8,
  submitOnEnter = false,
  mentionRequestKey,
  menuPortalTargetRef,
  mentionOptions,
  onValueChange,
  className,
  onBlur,
  onClick,
  onFocus,
  onKeyDown,
  onKeyUp,
  ...props
}: MentionInputProps) {
  const t = useUiText();

  const editorRef = useRef<HTMLDivElement | null>(null);
  const lastMentionRequestKey = useRef(mentionRequestKey);
  const pendingCaretRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  const pendingPlainInsertSeedRef = useRef<PlainInsertSeed | null>(null);
  const compositionSeedRef = useRef<CompositionSeed | null>(null);
  const renderedSignatureRef = useRef<string | null>(null);
  const mentionMenuId = useId();
  const [focused, setFocused] = useState(false);
  const [caret, setCaret] = useState(value.length);
  const [activeIndex, setActiveIndex] = useState(0);
  const normalizedOptions = useMemo(
    () => normalizeMentionOptions(mentionOptions),
    [mentionOptions],
  );
  const activeMention = focused ? findActiveMention(value, caret) : null;
  const menuOptions = useMemo(() => {
    if (activeMention === null) {
      return [];
    }

    const query = activeMention.query.toLocaleLowerCase();
    if (query === "") {
      return normalizedOptions;
    }

    const filtered = normalizedOptions.filter((option) => option.search.includes(query));
    return filtered.length === 0 ? normalizedOptions : filtered;
  }, [activeMention, normalizedOptions]);
  const menuOpen = focused && activeMention !== null && menuOptions.length > 0;
  const selectedIndex =
    menuOptions.length === 0 ? 0 : Math.min(activeIndex, menuOptions.length - 1);
  const selectedOptionId = menuOpen ? `${mentionMenuId}-option-${selectedIndex}` : undefined;
  const disabled = props.disabled === true;
  const ariaLabel = props["aria-label"];

  const normalizeEditorText = (editor: HTMLDivElement): string => {
    let text = "";
    const collectText = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent ?? "";
        return;
      }

      if (node instanceof HTMLElement && node.dataset.mentionValue !== undefined) {
        text += node.dataset.mentionValue;
        return;
      }

      for (const child of node.childNodes) {
        collectText(child);
      }
    };

    collectText(editor);
    return text;
  };

  const editorContainsSelection = (editor: HTMLDivElement): boolean => {
    const selection = globalThis.getSelection?.();
    if (selection === undefined || selection === null || selection.rangeCount === 0) {
      return false;
    }

    const range = selection.getRangeAt(0);
    const startNode = range.startContainer;
    const endNode = range.endContainer;
    return editor.contains(startNode) && editor.contains(endNode);
  };

  const editorOffsetFromRange = (editor: HTMLDivElement, range: Range): number => {
    const beforeRange = range.cloneRange();
    beforeRange.selectNodeContents(editor);
    beforeRange.setEnd(range.endContainer, range.endOffset);
    return beforeRange.toString().length;
  };

  const selectionOffsets = (editor: HTMLDivElement): { start: number; end: number } => {
    const selection = globalThis.getSelection?.();
    if (selection === undefined || selection === null || selection.rangeCount === 0) {
      return { start: value.length, end: value.length };
    }

    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) {
      return { start: value.length, end: value.length };
    }

    const startRange = range.cloneRange();
    startRange.collapse(true);
    const endRange = range.cloneRange();
    endRange.collapse(false);
    const start = editorOffsetFromRange(editor, startRange);
    const end = editorOffsetFromRange(editor, endRange);
    return start <= end ? { start, end } : { start: end, end: start };
  };

  const setEditorCaret = (editor: HTMLDivElement, nextCaret: number) => {
    const target = Math.max(0, Math.min(nextCaret, normalizeEditorText(editor).length));
    const range = document.createRange();
    const selection = globalThis.getSelection?.();
    let current = 0;
    let placed = false;

    const placeInside = (node: Node): boolean => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent ?? "";
        const next = current + text.length;
        if (target <= next) {
          range.setStart(node, Math.max(0, target - current));
          range.collapse(true);
          placed = true;
          return true;
        }
        current = next;
        return false;
      }

      if (node instanceof HTMLElement && node.dataset.mentionValue !== undefined) {
        const tokenLength = node.dataset.mentionValue.length;
        const next = current + tokenLength;
        if (target <= next) {
          if (target - current <= tokenLength / 2) {
            range.setStartBefore(node);
          } else {
            range.setStartAfter(node);
          }
          range.collapse(true);
          placed = true;
          return true;
        }
        current = next;
        return false;
      }

      for (const child of node.childNodes) {
        if (placeInside(child)) {
          return true;
        }
      }

      return false;
    };

    placeInside(editor);
    if (!placed) {
      range.selectNodeContents(editor);
      range.collapse(false);
    }

    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  const focusControl = (nextCaret: number) => {
    pendingCaretRef.current = nextCaret;
    const editor = editorRef.current;
    if (editor !== null) {
      editor.focus();
      // The layout effect places the caret again after a pending value update.
      // A delayed callback could otherwise overwrite subsequent typing/selection.
      setEditorCaret(editor, nextCaret);
    }
  };

  const commitMention = (option: NormalizedMentionOption) => {
    if (activeMention === null) {
      return;
    }

    const mention = `@${option.handle} `;
    const nextValue = `${value.slice(0, activeMention.start)}${mention}${value.slice(
      activeMention.end,
    )}`;
    const nextCaret = activeMention.start + mention.length;
    onValueChange(nextValue);
    setCaret(nextCaret);
    setActiveIndex(0);
    focusControl(nextCaret);
  };

  const updateValueWithCaret = (nextValue: string, nextCaret: number) => {
    pendingCaretRef.current = nextCaret;
    setCaret(nextCaret);
    onValueChange(nextValue);
  };

  const replaceSelectionWithText = (text: string): PlainInsertSeed => {
    const editor = editorRef.current;
    if (editor === null) {
      const nextValue = `${value}${text}`;
      updateValueWithCaret(nextValue, nextValue.length);
      return {
        data: text,
        start: value.length,
        end: nextValue.length,
        valueBefore: value,
        createdAt: Date.now(),
      };
    }

    const currentValue = normalizeEditorText(editor);
    const offsets = selectionOffsets(editor);
    updateValueWithCaret(
      `${currentValue.slice(0, offsets.start)}${text}${currentValue.slice(offsets.end)}`,
      offsets.start + text.length,
    );
    return {
      data: text,
      start: offsets.start,
      end: offsets.start + text.length,
      valueBefore: currentValue,
      createdAt: Date.now(),
    };
  };

  const insertLineBreakAtSelection = () => {
    if (!multiline) {
      return false;
    }

    pendingPlainInsertSeedRef.current = null;
    replaceSelectionWithText("\n");
    return true;
  };

  const resolveTrailingLineBreakInsert = (
    nextValue: string,
    nextCaret: number,
  ): { nextValue: string; nextCaret: number } | null => {
    if (
      !value.endsWith("\n") ||
      caret !== value.length ||
      !nextValue.endsWith("\n") ||
      nextCaret !== nextValue.length - 1
    ) {
      return null;
    }

    const beforeBreak = value.slice(0, -1);
    if (!nextValue.startsWith(beforeBreak)) {
      return null;
    }

    const inserted = nextValue.slice(beforeBreak.length, -1);
    if (inserted === "") {
      return null;
    }

    return {
      nextValue: `${value}${inserted}`,
      nextCaret: value.length + inserted.length,
    };
  };

  const resolveCompositionSeed = (
    nextValue: string,
    nextCaret: number,
    finalData?: string,
    clearOnMiss = false,
  ): { nextValue: string; nextCaret: number } => {
    const seed = compositionSeedRef.current;
    if (seed === null) {
      return { nextValue, nextCaret };
    }

    const resolvedFinalData = finalData ?? seed.finalData;
    if (resolvedFinalData !== undefined) {
      compositionSeedRef.current = { ...seed, finalData: resolvedFinalData };
    }

    if (
      resolvedFinalData !== undefined &&
      resolvedFinalData !== "" &&
      nextValue.slice(seed.start, seed.start + seed.data.length) === seed.data &&
      nextValue.slice(
        seed.start + seed.data.length,
        seed.start + seed.data.length + resolvedFinalData.length,
      ) === resolvedFinalData
    ) {
      compositionSeedRef.current = null;
      return {
        nextValue: `${nextValue.slice(0, seed.start)}${nextValue.slice(
          seed.start + seed.data.length,
        )}`,
        nextCaret: Math.max(seed.start, nextCaret - seed.data.length),
      };
    }

    if (
      resolvedFinalData !== undefined &&
      resolvedFinalData !== "" &&
      nextValue.slice(seed.start, seed.start + resolvedFinalData.length) === resolvedFinalData
    ) {
      compositionSeedRef.current = null;
      return { nextValue, nextCaret };
    }

    if (clearOnMiss && resolvedFinalData !== undefined) {
      compositionSeedRef.current = null;
    }

    return { nextValue, nextCaret };
  };

  const requestMentionMenu = () => {
    const editor = editorRef.current;
    const nextCaret =
      editor === null || !editorContainsSelection(editor) ? caret : selectionOffsets(editor).end;
    const mentionAtCaret = findActiveMention(value, nextCaret);
    if (mentionAtCaret !== null) {
      setFocused(true);
      setCaret(nextCaret);
      setActiveIndex(0);
      focusControl(nextCaret);
      return;
    }

    const previousChar = nextCaret === 0 ? "" : (value[nextCaret - 1] ?? "");
    const prefix = previousChar !== "" && mentionBoundaryPattern.test(previousChar) ? " @" : "@";
    const nextValue = `${value.slice(0, nextCaret)}${prefix}${value.slice(nextCaret)}`;
    const nextSelectionStart = nextCaret + prefix.length;
    setFocused(true);
    setCaret(nextSelectionStart);
    setActiveIndex(0);
    updateValueWithCaret(nextValue, nextSelectionStart);
    focusControl(nextSelectionStart);
  };

  useEffect(() => {
    if (mentionRequestKey === undefined || lastMentionRequestKey.current === mentionRequestKey) {
      return;
    }

    lastMentionRequestKey.current = mentionRequestKey;
    requestMentionMenu();
  }, [mentionRequestKey]);

  useEffect(() => {
    setActiveIndex(0);
  }, [activeMention?.start, activeMention?.query]);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (editor === null || composingRef.current) {
      return;
    }

    const editorParts = splitMentionText(value, activeMention);
    const signature = editorPartsSignature(editorParts);
    const editorText = normalizeEditorText(editor);
    const needsTextSync = editorText !== value;
    const hasMentionTokenDom = editor.querySelector("[data-mention-value]") !== null;
    const needsTokenSync =
      (hasMentionParts(editorParts) || hasMentionTokenDom) &&
      renderedSignatureRef.current !== signature;

    if (needsTextSync || needsTokenSync) {
      // Restoring a selection in a blurred contenteditable can steal focus in Chromium.
      const selection =
        editor.ownerDocument.activeElement === editor && editorContainsSelection(editor)
          ? selectionOffsets(editor)
          : null;
      const nativeSelection = editor.ownerDocument.getSelection();
      const backward =
        nativeSelection !== null &&
        nativeSelection.rangeCount > 0 &&
        nativeSelection.anchorNode === nativeSelection.getRangeAt(0).endContainer &&
        nativeSelection.anchorOffset === nativeSelection.getRangeAt(0).endOffset;
      renderEditorParts(editor, editorParts);
      if (pendingCaretRef.current === null && selection !== null) {
        setEditorCaret(editor, backward ? selection.end : selection.start);
        const anchor = nativeSelection?.anchorNode;
        const anchorOffset = nativeSelection?.anchorOffset;
        if (selection.start !== selection.end && anchor != null && anchorOffset !== undefined) {
          setEditorCaret(editor, backward ? selection.start : selection.end);
          if (nativeSelection?.focusNode != null) {
            nativeSelection.setBaseAndExtent(
              anchor,
              anchorOffset,
              nativeSelection.focusNode,
              nativeSelection.focusOffset,
            );
          }
        }
      }
    }
    renderedSignatureRef.current = signature;
    if (value === "") {
      pendingPlainInsertSeedRef.current = null;
      compositionSeedRef.current = null;
    }

    if (pendingCaretRef.current !== null) {
      setEditorCaret(editor, pendingCaretRef.current);
      pendingCaretRef.current = null;
    }
  }, [activeMention, value]);

  const commitEditorValue = ({
    clearCompositionSeedOnMiss = false,
    compositionData,
  }: {
    clearCompositionSeedOnMiss?: boolean;
    compositionData?: string;
  } = {}) => {
    const editor = editorRef.current;
    if (editor === null) {
      return;
    }

    const resolved = resolveCompositionSeed(
      normalizeEditorText(editor),
      selectionOffsets(editor).end,
      compositionData,
      clearCompositionSeedOnMiss,
    );
    updateValueWithCaret(resolved.nextValue, resolved.nextCaret);
  };

  const handleKeyDown = (event: KeyboardEvent<MentionInputControl>) => {
    if (composingRef.current || eventIsComposing(event)) {
      onKeyDown?.(event);
      return;
    }

    if (menuOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % menuOptions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => (index - 1 + menuOptions.length) % menuOptions.length);
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey && !event.metaKey) || event.key === "Tab") {
        const option = menuOptions[selectedIndex];
        if (option === undefined) {
          return;
        }
        event.preventDefault();
        commitMention(option);
        return;
      }
    }

    const editor = editorRef.current;
    if (editor !== null && (event.key === "Backspace" || event.key === "Delete")) {
      const offsets = selectionOffsets(editor);
      if (offsets.start !== offsets.end) {
        event.preventDefault();
        pendingPlainInsertSeedRef.current = null;
        compositionSeedRef.current = null;
        updateValueWithCaret(
          `${value.slice(0, offsets.start)}${value.slice(offsets.end)}`,
          offsets.start,
        );
        return;
      }

      if (event.key === "Backspace" && offsets.start > 0 && value[offsets.start - 1] === "\n") {
        event.preventDefault();
        pendingPlainInsertSeedRef.current = null;
        compositionSeedRef.current = null;
        updateValueWithCaret(
          `${value.slice(0, offsets.start - 1)}${value.slice(offsets.start)}`,
          offsets.start - 1,
        );
        return;
      }

      if (event.key === "Delete" && value[offsets.start] === "\n") {
        event.preventDefault();
        pendingPlainInsertSeedRef.current = null;
        compositionSeedRef.current = null;
        updateValueWithCaret(
          `${value.slice(0, offsets.start)}${value.slice(offsets.start + 1)}`,
          offsets.start,
        );
        return;
      }

      const ranges = mentionRanges(value);
      const deleteRange = ranges.find((range) => {
        if (event.key === "Backspace") {
          return (
            (offsets.start > range.start && offsets.start <= range.end) ||
            (offsets.start === range.end + 1 && value[range.end] === " ")
          );
        }

        return offsets.start >= range.start && offsets.start < range.end;
      });

      if (deleteRange !== undefined) {
        event.preventDefault();
        pendingPlainInsertSeedRef.current = null;
        compositionSeedRef.current = null;
        const deleteEnd =
          event.key === "Backspace" &&
          offsets.start === deleteRange.end + 1 &&
          value[deleteRange.end] === " "
            ? deleteRange.end + 1
            : deleteRange.end;
        updateValueWithCaret(
          `${value.slice(0, deleteRange.start)}${value.slice(deleteEnd)}`,
          deleteRange.start,
        );
        return;
      }

      if (event.key === "Backspace" && offsets.start > 0) {
        event.preventDefault();
        pendingPlainInsertSeedRef.current = null;
        compositionSeedRef.current = null;
        updateValueWithCaret(
          `${value.slice(0, offsets.start - 1)}${value.slice(offsets.start)}`,
          offsets.start - 1,
        );
        return;
      }

      if (event.key === "Delete" && offsets.start < value.length) {
        event.preventDefault();
        pendingPlainInsertSeedRef.current = null;
        compositionSeedRef.current = null;
        updateValueWithCaret(
          `${value.slice(0, offsets.start)}${value.slice(offsets.start + 1)}`,
          offsets.start,
        );
        return;
      }
    }

    if (multiline && event.key === "Enter") {
      event.preventDefault();
      if (submitOnEnter && !event.shiftKey && !event.metaKey) {
        editor?.closest("form")?.requestSubmit();
        return;
      }

      insertLineBreakAtSelection();
      return;
    }

    if (!multiline && event.key === "Enter") {
      event.preventDefault();
      editor?.closest("form")?.requestSubmit();
      return;
    }

    onKeyDown?.(event);
  };

  const handleInput = (event: FormEvent<MentionInputControl>) => {
    if (composingRef.current || eventIsComposing(event)) {
      return;
    }

    const editor = editorRef.current;
    if (editor === null) {
      return;
    }

    const rawNextValue = normalizeEditorText(editor);
    const rawNextCaret = selectionOffsets(editor).end;
    const trailingLineBreakInsert = resolveTrailingLineBreakInsert(rawNextValue, rawNextCaret);
    const nextValue = trailingLineBreakInsert?.nextValue ?? rawNextValue;
    const nextCaret = trailingLineBreakInsert?.nextCaret ?? rawNextCaret;
    const inputDetail = inputEventDetail(event);

    if (inputDetail.inputType === "insertText" && isPotentialImeSeed(inputDetail.data)) {
      const start = nextCaret - inputDetail.data.length;
      const valueBefore = `${nextValue.slice(0, start)}${nextValue.slice(nextCaret)}`;
      pendingPlainInsertSeedRef.current =
        start >= 0 && valueBefore === value
          ? {
              data: inputDetail.data,
              start,
              end: nextCaret,
              valueBefore,
              createdAt: Date.now(),
            }
          : null;
    } else {
      pendingPlainInsertSeedRef.current = null;
    }

    const resolved = resolveCompositionSeed(nextValue, nextCaret, undefined, true);
    updateValueWithCaret(resolved.nextValue, resolved.nextCaret);
  };

  const handleBeforeInput = (event: FormEvent<MentionInputControl>) => {
    if (composingRef.current || eventIsComposing(event)) {
      return;
    }

    const detail = inputEventDetail(event);
    if (detail.inputType === "insertParagraph" || detail.inputType === "insertLineBreak") {
      if (insertLineBreakAtSelection()) {
        event.preventDefault();
      }
      return;
    }

    pendingPlainInsertSeedRef.current = null;
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const text = event.clipboardData.getData("text/plain");
    const editor = editorRef.current;
    if (editor === null) {
      return;
    }

    const offsets = selectionOffsets(editor);
    const nextValue = `${value.slice(0, offsets.start)}${text}${value.slice(offsets.end)}`;
    updateValueWithCaret(nextValue, offsets.start + text.length);
  };

  const handleSelectionChange = () => {
    const editor = editorRef.current;
    if (editor === null || !editorContainsSelection(editor)) {
      return;
    }

    setCaret(selectionOffsets(editor).end);
  };

  const editorClassName = cn(
    "mention-input-editor",
    multiline ? "is-multiline" : "is-singleline",
    className,
  );
  const mentionMenu = menuOpen ? (
    <div
      className="mention-menu"
      id={mentionMenuId}
      role="listbox"
      aria-label={t("Mention people")}
    >
      {menuOptions.map((option, index) => (
        <button
          className={cn("mention-option", index === selectedIndex ? "is-selected" : undefined)}
          type="button"
          role="option"
          id={`${mentionMenuId}-option-${index}`}
          aria-selected={index === selectedIndex}
          onMouseEnter={() => setActiveIndex(index)}
          onMouseDown={(event) => {
            event.preventDefault();
            commitMention(option);
          }}
          key={option.id}
        >
          <span className="mention-option-text">@{option.handle}</span>
        </button>
      ))}
    </div>
  ) : null;
  const menuPortalTarget = menuPortalTargetRef?.current;

  return (
    <span className={cn("mention-input", multiline ? "is-multiline" : undefined)}>
      <div
        className={editorClassName}
        contentEditable={!disabled}
        role="textbox"
        aria-label={ariaLabel}
        aria-multiline={multiline}
        aria-disabled={disabled}
        aria-expanded={menuOpen}
        {...(menuOpen ? { "aria-controls": mentionMenuId } : {})}
        {...(selectedOptionId === undefined ? {} : { "aria-activedescendant": selectedOptionId })}
        data-placeholder={props.placeholder}
        data-max-rows={maxRows}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        onClick={(event) => {
          handleSelectionChange();
          onClick?.(event);
        }}
        onFocus={(event) => {
          setFocused(true);
          if (pendingCaretRef.current === null) handleSelectionChange();
          onFocus?.(event);
        }}
        onCompositionStart={() => {
          composingRef.current = true;
          pendingCaretRef.current = null;
          const editor = editorRef.current;
          const seed = pendingPlainInsertSeedRef.current;
          pendingPlainInsertSeedRef.current = null;
          if (
            editor !== null &&
            seed !== null &&
            Date.now() - seed.createdAt < 500 &&
            normalizeEditorText(editor).slice(seed.start, seed.end) === seed.data
          ) {
            compositionSeedRef.current = seed;
            // Keep the browser's marked text and selection intact until compositionend.
          } else {
            compositionSeedRef.current = null;
          }
        }}
        onCompositionEnd={(event) => {
          composingRef.current = false;
          const detail = inputEventDetail(event);
          commitEditorValue(
            detail.data === null
              ? {}
              : {
                  compositionData: detail.data,
                },
          );
        }}
        onBeforeInput={handleBeforeInput}
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onKeyUp={(event) => {
          if (!composingRef.current && !eventIsComposing(event)) {
            handleSelectionChange();
          }
          onKeyUp?.(event);
        }}
        onPaste={handlePaste}
        ref={editorRef}
        suppressContentEditableWarning
      />
      {menuPortalTarget === undefined || menuPortalTarget === null
        ? mentionMenu
        : createPortal(mentionMenu, menuPortalTarget)}
    </span>
  );
}
