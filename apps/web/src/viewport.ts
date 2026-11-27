const viewportHeightProperty = "--tutti-viewport-height";
const viewportOffsetTopProperty = "--tutti-viewport-offset-top";

/**
 * Keep mobile app-like layouts aligned to the browser's visible viewport.
 *
 * iOS Safari resizes and can pan the visual viewport when its keyboard opens
 * without changing the layout viewport used by `vh`/`dvh` in every release.
 * Publishing these values once at the app root lets the shared workspace CSS
 * keep its Header fixed while only the active page body becomes shorter.
 */
export function installVisualViewportSizing(
  documentRoot: Document,
  browserWindow: Window = window,
): () => void {
  const root = documentRoot.documentElement;
  const visualViewport = browserWindow.visualViewport;

  const update = () => {
    const height = visualViewport?.height ?? browserWindow.innerHeight;
    const offsetTop = visualViewport?.offsetTop ?? 0;

    root.style.setProperty(viewportHeightProperty, `${Math.max(0, height)}px`);
    root.style.setProperty(viewportOffsetTopProperty, `${Math.max(0, offsetTop)}px`);
  };

  update();
  browserWindow.addEventListener("resize", update);
  browserWindow.addEventListener("orientationchange", update);
  visualViewport?.addEventListener("resize", update);
  visualViewport?.addEventListener("scroll", update);

  return () => {
    browserWindow.removeEventListener("resize", update);
    browserWindow.removeEventListener("orientationchange", update);
    visualViewport?.removeEventListener("resize", update);
    visualViewport?.removeEventListener("scroll", update);
    root.style.removeProperty(viewportHeightProperty);
    root.style.removeProperty(viewportOffsetTopProperty);
  };
}
