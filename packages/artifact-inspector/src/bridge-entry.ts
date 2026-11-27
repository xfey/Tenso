import { installArtifactInspectorBridge } from "./bridge.js";

function controllerOriginsFromCurrentScript(documentValue: Document): string[] {
  const encoded = documentValue.currentScript?.getAttribute("data-tutti-controller-origins");
  if (encoded === null || encoded === undefined) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(encoded);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.flatMap((value) => {
      if (typeof value !== "string") {
        return [];
      }
      try {
        const origin = new URL(value);
        return (origin.protocol === "https:" || origin.protocol === "http:") &&
          origin.origin === value
          ? [origin.origin]
          : [];
      } catch {
        return [];
      }
    }).slice(0, 8);
  } catch {
    return [];
  }
}

installArtifactInspectorBridge(window, controllerOriginsFromCurrentScript(document));
