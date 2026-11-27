import { finder } from "@medv/finder";

import type {
  ArtifactElementAnchor,
  ArtifactElementTarget,
  ArtifactResolution,
  ArtifactSemanticSnapshot,
  ArtifactSelectorPathSegment,
} from "./model.js";
import { composedAncestry, snapshotElement } from "./selection.js";

const TUTTI_ANCHOR_ATTRIBUTE = "data-tutti-anchor";
const TEST_ID_ATTRIBUTE = "data-testid";
const MAX_ATTRIBUTE_LENGTH = 160;
const MAX_SELECTOR_LENGTH = 1_024;
const MAX_SELECTOR_PATH_SEGMENTS = 4;
const MAX_RESOLVER_ELEMENTS = 5_000;

function boundedAttribute(value: string | null, maxLength = MAX_ATTRIBUTE_LENGTH): string | undefined {
  if (value === null) {
    return undefined;
  }
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= maxLength ? normalized : undefined;
}

function looksGenerated(value: string): boolean {
  return (
    /(?:^|[-_])[a-f\d]{8,}(?:$|[-_])/iu.test(value) ||
    /^[a-f\d]{16,}$/iu.test(value) ||
    /\d{6,}/u.test(value)
  );
}

function safeId(value: string): boolean {
  return (
    value.length >= 2 &&
    value.length <= 128 &&
    /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value) &&
    !looksGenerated(value)
  );
}

function safeClassName(value: string): boolean {
  return (
    value.length >= 3 &&
    value.length <= 64 &&
    /^[A-Za-z][A-Za-z0-9_-]*$/u.test(value) &&
    !looksGenerated(value)
  );
}

function cssEscape(value: string): string {
  return globalThis.CSS?.escape === undefined
    ? value.replace(/[^A-Za-z0-9_-]/gu, (match) => `\\${match}`)
    : globalThis.CSS.escape(value);
}

function queryRootFor(element: Element): Document | ShadowRoot {
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root : element.ownerDocument;
}

function structuralSelector(element: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;
  while (current !== null && parts.length < 8) {
    const tag = current.tagName.toLowerCase();
    const siblings = current.parentElement
      ? Array.from(current.parentElement.children).filter(
          (candidate) => candidate.tagName === current?.tagName,
        )
      : [];
    const index = siblings.indexOf(current);
    parts.unshift(index <= 0 ? tag : `${tag}:nth-of-type(${index + 1})`);
    if (current.parentElement === null) {
      break;
    }
    current = current.parentElement;
  }
  return parts.join(" > ");
}

function selectorForElement(element: Element, root: Document | ShadowRoot): string {
  try {
    const selected = finder(element, {
      root: root as unknown as Element,
      idName: safeId,
      className: safeClassName,
      tagName: () => true,
      attr: (name, value) =>
        (name === TUTTI_ANCHOR_ATTRIBUTE || name === TEST_ID_ATTRIBUTE) &&
        value.length <= MAX_ATTRIBUTE_LENGTH,
      timeoutMs: 12,
      seedMinLength: 2,
      optimizedMinLength: 2,
      maxNumberOfPathChecks: 240,
    });
    if (selected.length > 0 && selected.length <= MAX_SELECTOR_LENGTH) {
      return selected;
    }
  } catch {
    // The bounded structural selector below is the required fallback.
  }
  return structuralSelector(element).slice(0, MAX_SELECTOR_LENGTH);
}

export function selectorPathForElement(element: Element): ArtifactSelectorPathSegment[] {
  const reversed: ArtifactSelectorPathSegment[] = [];
  let current: Element = element;
  while (reversed.length < MAX_SELECTOR_PATH_SEGMENTS) {
    const root = queryRootFor(current);
    reversed.push({
      root: root instanceof ShadowRoot ? "open_shadow_root" : "document",
      selector: selectorForElement(current, root),
    });
    if (!(root instanceof ShadowRoot)) {
      break;
    }
    current = root.host;
  }
  return reversed.reverse();
}

function semanticPathFor(snapshot: ArtifactSemanticSnapshot): ArtifactElementAnchor["semantic_path"] {
  return [
    ...snapshot.context
      .slice()
      .reverse()
      .map((context) => ({
        ...(context.role === undefined ? {} : { role: context.role }),
        ...(context.accessible_name === undefined
          ? {}
          : { accessible_name: context.accessible_name }),
      })),
    {
      ...(snapshot.role === undefined ? {} : { role: snapshot.role }),
      ...(snapshot.accessible_name === undefined
        ? {}
        : { accessible_name: snapshot.accessible_name }),
    },
  ]
    .filter((item) => item.role !== undefined || item.accessible_name !== undefined)
    .slice(-4);
}

export function anchorForElement(
  element: Element,
  snapshot = snapshotElement(element),
): ArtifactElementAnchor {
  const explicitAnchor = boundedAttribute(element.getAttribute(TUTTI_ANCHOR_ATTRIBUTE));
  const id = boundedAttribute(element.id);
  const testId = boundedAttribute(element.getAttribute(TEST_ID_ATTRIBUTE));
  const stableAttributes = {
    ...(id !== undefined && safeId(id) ? { id } : {}),
    ...(testId === undefined ? {} : { test_id: testId }),
  };
  return {
    version: 1,
    ...(explicitAnchor === undefined ? {} : { explicit_anchor: explicitAnchor }),
    ...(Object.keys(stableAttributes).length === 0
      ? {}
      : { stable_attributes: stableAttributes }),
    semantic_path: semanticPathFor(snapshot),
    selector_path: selectorPathForElement(element),
  };
}

function controlledFallbackElement(element: Element): Element | null {
  for (const ancestor of composedAncestry(element)) {
    const controlledId = boundedAttribute(ancestor.id, 128);
    if (controlledId === undefined) {
      continue;
    }
    const root = queryRootFor(ancestor);
    const candidates = Array.from(
      root.querySelectorAll(`[aria-controls="${cssEscape(controlledId)}"]`),
    ).filter((candidate) => candidate !== element && !ancestor.contains(candidate));
    if (candidates.length === 1) {
      return candidates[0] ?? null;
    }
  }
  return null;
}

export function targetForElement(
  element: Element,
  options: { includeFallbackContext?: boolean } = {},
): ArtifactElementTarget {
  const snapshot = snapshotElement(element);
  const fallback =
    options.includeFallbackContext === false ? null : controlledFallbackElement(element);
  return {
    snapshot,
    anchor: anchorForElement(element, snapshot),
    ...(fallback === null
      ? {}
      : {
          fallback_context: {
            snapshot: snapshotElement(fallback),
            anchor: anchorForElement(fallback),
          },
        }),
  };
}

function uniqueQuery(root: ParentNode, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

function allElementsIncludingOpenShadow(documentValue: Document): Element[] {
  const result: Element[] = [];
  const roots: ParentNode[] = [documentValue];
  while (roots.length > 0 && result.length < MAX_RESOLVER_ELEMENTS) {
    const root = roots.shift();
    if (root === undefined) {
      break;
    }
    for (const element of Array.from(root.querySelectorAll("*"))) {
      result.push(element);
      if (element.shadowRoot !== null) {
        roots.push(element.shadowRoot);
      }
      if (result.length === MAX_RESOLVER_ELEMENTS) {
        break;
      }
    }
  }
  return result;
}

function resolveSelectorPath(
  documentValue: Document,
  path: ArtifactSelectorPathSegment[],
): Element[] {
  let root: Document | ShadowRoot = documentValue;
  let current: Element | null = null;
  for (const [index, segment] of path.entries()) {
    if (
      (index === 0 && segment.root !== "document") ||
      (index > 0 && segment.root !== "open_shadow_root")
    ) {
      return [];
    }
    const matches = uniqueQuery(root, segment.selector);
    if (matches.length !== 1) {
      return matches;
    }
    current = matches[0] ?? null;
    if (index < path.length - 1) {
      if (current?.shadowRoot === null || current?.shadowRoot === undefined) {
        return [];
      }
      root = current.shadowRoot;
    }
  }
  return current === null ? [] : [current];
}

function snapshotMatches(element: Element, snapshot: ArtifactSemanticSnapshot): boolean {
  const current = snapshotElement(element);
  return (
    current.tag_name === snapshot.tag_name &&
    (snapshot.role === undefined || current.role === snapshot.role) &&
    (snapshot.accessible_name === undefined ||
      current.accessible_name === snapshot.accessible_name)
  );
}

function scopedSemanticMatches(
  elements: Element[],
  snapshot: ArtifactSemanticSnapshot,
): Element[] {
  const nearestContext = snapshot.context[0];
  return elements.filter((element) => {
    if (!snapshotMatches(element, snapshot)) {
      return false;
    }
    if (nearestContext === undefined) {
      return true;
    }
    return composedAncestry(element)
      .slice(1)
      .some((ancestor) => {
        const candidate = snapshotElement(ancestor);
        return (
          candidate.tag_name === nearestContext.tag_name &&
          (nearestContext.role === undefined || candidate.role === nearestContext.role) &&
          (nearestContext.accessible_name === undefined ||
            candidate.accessible_name === nearestContext.accessible_name)
        );
      });
  });
}

function narrowMatches(
  matches: Element[],
  target: ArtifactElementTarget,
  selectorMatches: Element[],
): ArtifactResolution | null {
  const semanticMatches = matches.filter((element) => snapshotMatches(element, target.snapshot));
  if (semanticMatches.length === 1) {
    return { status: "exact", element: semanticMatches[0] as Element };
  }
  if (selectorMatches.length === 1 && semanticMatches.includes(selectorMatches[0] as Element)) {
    return { status: "exact", element: selectorMatches[0] as Element };
  }
  return semanticMatches.length > 1 || matches.length > 1 ? { status: "ambiguous" } : null;
}

function resolveWithoutFallback(
  documentValue: Document,
  target: ArtifactElementTarget,
): ArtifactResolution {
  const allElements = allElementsIncludingOpenShadow(documentValue);
  const selectorMatches = resolveSelectorPath(documentValue, target.anchor.selector_path);

  if (target.anchor.explicit_anchor !== undefined) {
    const explicit = allElements.filter(
      (element) =>
        element.getAttribute(TUTTI_ANCHOR_ATTRIBUTE) === target.anchor.explicit_anchor,
    );
    if (explicit.length > 1) {
      return { status: "ambiguous" };
    }
    const narrowed = narrowMatches(explicit, target, selectorMatches);
    if (narrowed !== null) return narrowed;
  }

  const stable = target.anchor.stable_attributes;
  if (stable?.id !== undefined) {
    const byId = allElements.filter((element) => element.id === stable.id);
    const narrowed = narrowMatches(byId, target, selectorMatches);
    if (narrowed !== null) return narrowed;
  }
  if (stable?.test_id !== undefined) {
    const byTestId = allElements.filter(
      (element) => element.getAttribute(TEST_ID_ATTRIBUTE) === stable.test_id,
    );
    const narrowed = narrowMatches(byTestId, target, selectorMatches);
    if (narrowed !== null) return narrowed;
  }

  const semantic = scopedSemanticMatches(allElements, target.snapshot);
  if (semantic.length === 1) {
    return { status: "exact", element: semantic[0] as Element };
  }
  if (semantic.length > 1) {
    return selectorMatches.length === 1 && semantic.includes(selectorMatches[0] as Element)
      ? { status: "exact", element: selectorMatches[0] as Element }
      : { status: "ambiguous" };
  }
  if (selectorMatches.length === 1) {
    return { status: "exact", element: selectorMatches[0] as Element };
  }
  if (selectorMatches.length > 1) {
    return { status: "ambiguous" };
  }
  return { status: "missing" };
}

export function resolveArtifactTarget(
  documentValue: Document,
  target: ArtifactElementTarget,
): ArtifactResolution {
  const resolved = resolveWithoutFallback(documentValue, target);
  if (resolved.status !== "missing" || target.fallback_context === undefined) {
    return resolved;
  }
  const fallbackTarget: ArtifactElementTarget = {
    snapshot: target.fallback_context.snapshot,
    anchor: target.fallback_context.anchor,
  };
  const fallback = resolveWithoutFallback(documentValue, fallbackTarget);
  return fallback.status === "exact"
    ? { status: "context_only", element: fallback.element }
    : fallback;
}
