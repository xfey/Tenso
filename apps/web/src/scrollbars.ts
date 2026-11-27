const scrollbarActiveClass = "is-scrollbar-active";
const scrollbarVisibleMs = 1000;

function resolveScrollElement(event: Event, root: Document): Element {
  const target = event.target;
  if (target instanceof Element) {
    return target;
  }

  return root.scrollingElement ?? root.documentElement;
}

export function installTransientScrollbarBehavior(root: Document): () => void {
  const activeElements = new Map<Element, number>();

  const clearElement = (element: Element) => {
    const timeoutId = activeElements.get(element);
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
      activeElements.delete(element);
    }
    element.classList.remove(scrollbarActiveClass);
  };

  const activateElement = (element: Element) => {
    const previousTimeoutId = activeElements.get(element);
    if (previousTimeoutId !== undefined) {
      window.clearTimeout(previousTimeoutId);
    }

    element.classList.add(scrollbarActiveClass);
    const timeoutId = window.setTimeout(() => clearElement(element), scrollbarVisibleMs);
    activeElements.set(element, timeoutId);
  };

  const handleScroll = (event: Event) => {
    activateElement(resolveScrollElement(event, root));
  };

  root.addEventListener("scroll", handleScroll, { capture: true, passive: true });

  return () => {
    root.removeEventListener("scroll", handleScroll, true);
    for (const [element, timeoutId] of activeElements) {
      window.clearTimeout(timeoutId);
      element.classList.remove(scrollbarActiveClass);
    }
    activeElements.clear();
  };
}
