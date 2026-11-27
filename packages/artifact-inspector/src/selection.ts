import { computeAccessibleName, getRole, isDisabled } from "dom-accessibility-api";

import type {
  ArtifactCandidateLadder,
  ArtifactCandidateSummary,
  ArtifactElementKind,
  ArtifactSemanticContext,
  ArtifactSemanticSnapshot,
  ArtifactSemanticState,
} from "./model.js";

export const INSPECTOR_OWNED_ATTRIBUTE = "data-tutti-inspector-owned";
const TUTTI_ANCHOR_ATTRIBUTE = "data-tutti-anchor";
const TUTTI_SELECT_TARGET_ATTRIBUTE = "data-tutti-select-target";
const TUTTI_INSPECT_ATTRIBUTE = "data-tutti-inspect";
const MAX_ANCESTRY = 12;
const MAX_CANDIDATES = 6;
const MAX_ACCESSIBLE_NAME = 160;
const MAX_TEXT_EXCERPT = 280;
const SAME_BOUNDARY_EPSILON = 2;

const CONTROL_TAGS = new Set(["button", "input", "select", "textarea", "summary", "option"]);
const CONTROL_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);
const CONTAINER_TAGS = new Set([
  "article",
  "aside",
  "dialog",
  "fieldset",
  "form",
  "header",
  "footer",
  "main",
  "nav",
  "section",
  "ul",
  "ol",
  "li",
]);
const CONTAINER_ROLES = new Set([
  "article",
  "complementary",
  "dialog",
  "form",
  "group",
  "list",
  "listitem",
  "main",
  "menu",
  "navigation",
  "region",
  "toolbar",
  "tree",
]);

function normalizeText(value: string, maxLength: number): string | undefined {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length === 0) {
    return undefined;
  }
  return normalized.length <= maxLength
    ? normalized
    : `${normalized.slice(0, Math.max(1, maxLength - 1))}…`;
}

function safeRole(element: Element): string | undefined {
  try {
    return getRole(element) ?? undefined;
  } catch {
    return undefined;
  }
}

function safeAccessibleName(element: Element): string | undefined {
  try {
    return normalizeText(computeAccessibleName(element), MAX_ACCESSIBLE_NAME);
  } catch {
    return undefined;
  }
}

function tagName(element: Element): string {
  return element.tagName.toLowerCase();
}

function isContentEditable(element: Element): boolean {
  return (
    element instanceof HTMLElement &&
    (element.isContentEditable || element.getAttribute("contenteditable") === "true")
  );
}

function isFormValueElement(element: Element): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  );
}

function directTextExcerpt(element: Element, kind: ArtifactElementKind): string | undefined {
  if (isContentEditable(element) || isFormValueElement(element)) {
    return undefined;
  }
  if (kind === "container") {
    const heading = Array.from(element.children).find((child) =>
      /^h[1-6]$/u.test(tagName(child)),
    );
    return heading === undefined
      ? undefined
      : normalizeText(heading.textContent ?? "", MAX_TEXT_EXCERPT);
  }

  const ownText = Array.from(element.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent ?? "")
    .join(" ");
  const normalizedOwnText = normalizeText(ownText, MAX_TEXT_EXCERPT);
  if (normalizedOwnText !== undefined) {
    return normalizedOwnText;
  }
  return undefined;
}

function isNativeLink(element: Element): boolean {
  return tagName(element) === "a" && element.hasAttribute("href");
}

export function elementKind(element: Element, role = safeRole(element)): ArtifactElementKind {
  const tag = tagName(element);
  if (CONTROL_TAGS.has(tag) || CONTROL_ROLES.has(role ?? "") || isNativeLink(element)) {
    return "control";
  }
  if (CONTAINER_TAGS.has(tag) || CONTAINER_ROLES.has(role ?? "")) {
    return "container";
  }
  return "content";
}

function composedParent(element: Element): Element | null {
  if (element.assignedSlot != null) {
    return element.assignedSlot;
  }
  if (element.parentElement !== null) {
    return element.parentElement;
  }
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

export function composedAncestry(element: Element, maxDepth = MAX_ANCESTRY): Element[] {
  const ancestry: Element[] = [];
  let current: Element | null = element;
  while (current !== null && ancestry.length < maxDepth) {
    ancestry.push(current);
    current = composedParent(current);
  }
  return ancestry;
}

function isInspectorOwned(element: Element): boolean {
  return element.closest(`[${INSPECTOR_OWNED_ATTRIBUTE}]`) !== null;
}

function isInspectionDisabled(element: Element): boolean {
  return composedAncestry(element).some(
    (candidate) => candidate.getAttribute(TUTTI_INSPECT_ATTRIBUTE) === "off",
  );
}

function isVisible(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) {
    return false;
  }
  const view = element.ownerDocument.defaultView;
  if (view === null) {
    return true;
  }
  const style = view.getComputedStyle(element);
  return (
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    style.visibility !== "collapse" &&
    Number.parseFloat(style.opacity || "1") > 0.01
  );
}

function meaningfulBackground(value: string): boolean {
  return (
    value !== "transparent" &&
    value !== "rgba(0, 0, 0, 0)" &&
    value !== "rgba(0,0,0,0)" &&
    value !== ""
  );
}

function hasVisualBoundary(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  if (view === null) {
    return false;
  }
  const style = view.getComputedStyle(element);
  const borderWidth = [
    style.borderTopWidth,
    style.borderRightWidth,
    style.borderBottomWidth,
    style.borderLeftWidth,
  ].some((value) => Number.parseFloat(value || "0") > 0);
  return (
    meaningfulBackground(style.backgroundColor) ||
    borderWidth ||
    (style.boxShadow !== "none" && style.boxShadow !== "") ||
    (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth || "0") > 0)
  );
}

function sameBoundary(first: Element, second: Element): boolean {
  const a = first.getBoundingClientRect();
  const b = second.getBoundingClientRect();
  return (
    Math.abs(a.top - b.top) <= SAME_BOUNDARY_EPSILON &&
    Math.abs(a.left - b.left) <= SAME_BOUNDARY_EPSILON &&
    Math.abs(a.width - b.width) <= SAME_BOUNDARY_EPSILON &&
    Math.abs(a.height - b.height) <= SAME_BOUNDARY_EPSILON
  );
}

function semanticState(element: Element): ArtifactSemanticState | undefined {
  const state: ArtifactSemanticState = {};
  const booleanAria = (
    attribute: "aria-expanded" | "aria-selected" | "aria-checked" | "aria-pressed",
  ): boolean | undefined => {
    const value = element.getAttribute(attribute);
    return value === "true" ? true : value === "false" ? false : undefined;
  };
  const expanded = booleanAria("aria-expanded");
  const selected = booleanAria("aria-selected");
  const checked = booleanAria("aria-checked");
  const pressed = booleanAria("aria-pressed");
  if (expanded !== undefined) state.expanded = expanded;
  if (selected !== undefined) state.selected = selected;
  if (checked !== undefined) state.checked = checked;
  if (pressed !== undefined) state.pressed = pressed;
  try {
    if (isDisabled(element)) state.disabled = true;
  } catch {
    // Unsupported elements simply omit disabled state.
  }
  return Object.keys(state).length === 0 ? undefined : state;
}

function semanticContextFor(element: Element): ArtifactSemanticContext[] {
  const context: ArtifactSemanticContext[] = [];
  for (const ancestor of composedAncestry(element).slice(1)) {
    const role = safeRole(ancestor);
    const name = safeAccessibleName(ancestor);
    const kind = elementKind(ancestor, role);
    if (kind !== "container" && role === undefined && name === undefined) {
      continue;
    }
    context.push({
      tag_name: tagName(ancestor),
      ...(role === undefined ? {} : { role }),
      ...(name === undefined ? {} : { accessible_name: name }),
    });
    if (context.length === 3) {
      break;
    }
  }
  return context;
}

export function snapshotElement(element: Element): ArtifactSemanticSnapshot {
  const role = safeRole(element);
  const kind = elementKind(element, role);
  const accessibleName = safeAccessibleName(element);
  const textExcerpt = directTextExcerpt(element, kind);
  const state = semanticState(element);
  return {
    element_kind: kind,
    tag_name: tagName(element),
    ...(role === undefined ? {} : { role }),
    ...(accessibleName === undefined ? {} : { accessible_name: accessibleName }),
    ...(textExcerpt === undefined ? {} : { text_excerpt: textExcerpt }),
    context: semanticContextFor(element),
    ...(state === undefined ? {} : { state }),
  };
}

function hasMeaningfulSemantics(snapshot: ArtifactSemanticSnapshot): boolean {
  return (
    snapshot.element_kind === "control" ||
    snapshot.role !== undefined ||
    snapshot.accessible_name !== undefined ||
    snapshot.text_excerpt !== undefined
  );
}

function shouldKeepCandidate(element: Element, previous: Element | undefined): boolean {
  if (
    tagName(element) === "html" ||
    tagName(element) === "body" ||
    isInspectorOwned(element) ||
    !isVisible(element)
  ) {
    return false;
  }
  const snapshot = snapshotElement(element);
  const explicit =
    element.hasAttribute(TUTTI_ANCHOR_ATTRIBUTE) ||
    element.hasAttribute(TUTTI_SELECT_TARGET_ATTRIBUTE);
  if (previous !== undefined && sameBoundary(element, previous)) {
    return explicit || hasMeaningfulSemantics(snapshot) || hasVisualBoundary(element);
  }
  return explicit || hasMeaningfulSemantics(snapshot) || hasVisualBoundary(element);
}

function recommendedCandidateIndex(
  elements: Element[],
  summaries: ArtifactCandidateSummary[],
): number {
  const controlIndex = summaries.findIndex((summary) => summary.element_kind === "control");
  if (controlIndex >= 0) {
    return controlIndex;
  }
  const selectTargetIndex = elements.findIndex((element) =>
    element.hasAttribute(TUTTI_SELECT_TARGET_ATTRIBUTE),
  );
  return selectTargetIndex >= 0 ? selectTargetIndex : 0;
}

export function candidateLadderFromElement(element: Element): ArtifactCandidateLadder | null {
  if (isInspectionDisabled(element)) {
    return null;
  }
  const candidates: Element[] = [];
  for (const ancestor of composedAncestry(element)) {
    if (shouldKeepCandidate(ancestor, candidates.at(-1))) {
      candidates.push(ancestor);
    }
    if (candidates.length === MAX_CANDIDATES) {
      break;
    }
  }
  if (candidates.length === 0) {
    return null;
  }
  const summaries = candidates.map((candidate, candidateIndex) => ({
    ...snapshotElement(candidate),
    candidate_index: candidateIndex,
  }));
  return {
    recommended_index: recommendedCandidateIndex(candidates, summaries),
    candidates: candidates.map((candidate, candidateIndex) => ({
      element: candidate,
      summary: summaries[candidateIndex] as ArtifactCandidateSummary,
    })),
  };
}

export function eventHitElement(event: Event): Element | null {
  const pathElement = event.composedPath().find((item): item is Element => item instanceof Element);
  if (pathElement !== undefined && !isInspectorOwned(pathElement)) {
    return pathElement;
  }
  return event.target instanceof Element && !isInspectorOwned(event.target) ? event.target : null;
}
