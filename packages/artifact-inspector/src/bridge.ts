import { resolveArtifactTarget, targetForElement } from "./anchor.js";
import {
  ARTIFACT_INSPECTOR_VERSION,
  type ArtifactCandidateLadder,
  type ArtifactElementTarget,
} from "./model.js";
import {
  createArtifactInspectorEnvelope,
  currentArtifactDocumentUrl,
  isArtifactInspectorConnectEnvelope,
  isArtifactInspectorControllerCommand,
} from "./protocol.js";
import {
  candidateLadderFromElement,
  eventHitElement,
  INSPECTOR_OWNED_ATTRIBUTE,
} from "./selection.js";

type CaptureRecord = {
  id: string;
  ladder: ArtifactCandidateLadder;
};

type IframeShield = {
  surface: HTMLDivElement;
  resizeObserver: ResizeObserver;
};

const OVERLAY_BORDER = "#00ce8c";
const OVERLAY_FILL = "rgba(0, 206, 140, 0.10)";

function topLayerContainer(element: Element): Element | null {
  try {
    return element.closest("dialog:modal, [popover]:popover-open");
  } catch {
    return element.closest("dialog[open]");
  }
}

class InspectorOverlay {
  #host: HTMLDivElement | null = null;
  #surface: HTMLDivElement | null = null;
  #element: Element | null = null;
  #resizeObserver: ResizeObserver | null = null;
  #frame: number | null = null;

  constructor(private readonly documentValue: Document) {}

  highlight(element: Element): void {
    this.#element = element;
    this.#ensureHost(topLayerContainer(element) ?? this.documentValue.body);
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = new ResizeObserver(() => this.#schedule());
    this.#resizeObserver.observe(element);
    this.#schedule();
  }

  clear(): void {
    this.#element = null;
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    if (this.#frame !== null) {
      cancelAnimationFrame(this.#frame);
      this.#frame = null;
    }
    this.#host?.remove();
    this.#host = null;
    this.#surface = null;
  }

  refresh(): void {
    this.#schedule();
  }

  #ensureHost(container: Element): void {
    if (this.#host?.parentElement === container) {
      return;
    }
    this.#host?.remove();
    const host = this.documentValue.createElement("div");
    host.setAttribute(INSPECTOR_OWNED_ATTRIBUTE, "true");
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.pointerEvents = "none";
    host.style.zIndex = "2147483647";
    const shadow = host.attachShadow({ mode: "open" });
    const style = this.documentValue.createElement("style");
    style.textContent = `
      :host { all: initial; }
      .surface {
        position: fixed;
        box-sizing: border-box;
        border: 2px solid ${OVERLAY_BORDER};
        background: ${OVERLAY_FILL};
        border-radius: 4px;
        pointer-events: none;
        transition: top 60ms linear, left 60ms linear, width 60ms linear, height 60ms linear;
      }
    `;
    const surface = this.documentValue.createElement("div");
    surface.className = "surface";
    shadow.append(style, surface);
    container.append(host);
    this.#host = host;
    this.#surface = surface;
  }

  #schedule(): void {
    if (this.#frame !== null) {
      return;
    }
    this.#frame = requestAnimationFrame(() => {
      this.#frame = null;
      const element = this.#element;
      const surface = this.#surface;
      if (element === null || surface === null || !element.isConnected) {
        return;
      }
      const rect = element.getBoundingClientRect();
      surface.style.top = `${rect.top}px`;
      surface.style.left = `${rect.left}px`;
      surface.style.width = `${rect.width}px`;
      surface.style.height = `${rect.height}px`;
    });
  }
}

export class ArtifactInspectorBridge {
  readonly #overlay: InspectorOverlay;
  #channelId: string | null = null;
  #port: MessagePort | null = null;
  #active = false;
  #capture: CaptureRecord | null = null;
  #hoverFrame: number | null = null;
  #hoverElement: Element | null = null;
  #selectedElement: Element | null = null;
  #selectedTarget: ArtifactElementTarget | null = null;
  #mutationObserver: MutationObserver | null = null;
  #lastDocumentUrl: string;
  #navigationTimer: number | null = null;
  readonly #iframeShields = new Map<HTMLIFrameElement, IframeShield>();
  readonly #iframeShieldTargets = new WeakMap<Element, HTMLIFrameElement>();
  #iframeMutationObserver: MutationObserver | null = null;

  constructor(
    private readonly windowValue: Window = window,
    private readonly controllerOrigins: readonly string[] = [],
  ) {
    this.#overlay = new InspectorOverlay(windowValue.document);
    this.#lastDocumentUrl = currentArtifactDocumentUrl(windowValue.location);
  }

  install(): void {
    this.windowValue.addEventListener("message", this.#onWindowMessage);
    this.windowValue.addEventListener("scroll", this.#onViewportChanged, true);
    this.windowValue.addEventListener("resize", this.#onViewportChanged);
    this.#navigationTimer = this.windowValue.setInterval(() => this.#checkDocumentUrl(), 300);
  }

  uninstall(): void {
    this.#deactivate();
    this.windowValue.removeEventListener("message", this.#onWindowMessage);
    this.windowValue.removeEventListener("scroll", this.#onViewportChanged, true);
    this.windowValue.removeEventListener("resize", this.#onViewportChanged);
    if (this.#navigationTimer !== null) {
      this.windowValue.clearInterval(this.#navigationTimer);
      this.#navigationTimer = null;
    }
    this.#mutationObserver?.disconnect();
    this.#mutationObserver = null;
    this.#port?.close();
    this.#port = null;
    this.#overlay.clear();
  }

  readonly #onWindowMessage = (event: MessageEvent): void => {
    if (
      event.source !== this.windowValue.parent ||
      !this.controllerOrigins.includes(event.origin) ||
      event.ports.length !== 1 ||
      !isArtifactInspectorConnectEnvelope(event.data)
    ) {
      return;
    }
    this.#port?.close();
    this.#channelId = event.data.channel_id;
    this.#port = event.ports[0] ?? null;
    if (this.#port === null) {
      return;
    }
    this.#port.addEventListener("message", this.#onPortMessage);
    this.#port.start();
    this.#send("ready", {
      document_url: currentArtifactDocumentUrl(this.windowValue.location),
      inspector_version: ARTIFACT_INSPECTOR_VERSION,
    });
  };

  readonly #onPortMessage = (event: MessageEvent): void => {
    if (
      this.#channelId === null ||
      !isArtifactInspectorControllerCommand(event.data) ||
      event.data.channel_id !== this.#channelId
    ) {
      return;
    }
    const command = event.data;
    if (command.type === "activate") {
      this.#activate();
      return;
    }
    if (command.type === "deactivate") {
      this.#deactivate();
      return;
    }
    if (command.type === "clear_highlight") {
      this.#selectedElement = null;
      this.#selectedTarget = null;
      this.#mutationObserver?.disconnect();
      this.#overlay.clear();
      return;
    }
    if (command.type === "confirm_candidate") {
      const capture = this.#capture;
      if (
        capture === null ||
        capture.id !== command.payload.capture_id ||
        command.payload.candidate_index >= capture.ladder.candidates.length
      ) {
        this.#send("unavailable", { reason: "Candidate selection expired" }, command.request_id);
        return;
      }
      const selected = capture.ladder.candidates[command.payload.candidate_index]?.element;
      if (selected === undefined || !selected.isConnected) {
        this.#send("unavailable", { reason: "Selected element is no longer available" }, command.request_id);
        return;
      }
      const target = targetForElement(selected);
      this.#selectedElement = selected;
      this.#selectedTarget = target;
      this.#overlay.highlight(selected);
      this.#observeSelectedElement();
      this.#send("selection", { target }, command.request_id);
      return;
    }
    if (command.type === "resolve") {
      const resolution = resolveArtifactTarget(this.windowValue.document, command.payload.target);
      if (resolution.status === "exact" || resolution.status === "context_only") {
        this.#selectedElement = resolution.element;
        this.#selectedTarget = command.payload.target;
        this.#overlay.highlight(resolution.element);
        this.#observeSelectedElement();
      } else {
        this.#overlay.clear();
      }
      this.#send("resolution", { status: resolution.status }, command.request_id);
    }
  };

  #activate(): void {
    if (this.#active) {
      return;
    }
    this.#active = true;
    const documentValue = this.windowValue.document;
    documentValue.addEventListener("pointermove", this.#onPointerMove, true);
    documentValue.addEventListener("pointerdown", this.#onPointerDown, true);
    documentValue.addEventListener("click", this.#onClick, true);
    this.#syncIframeShields();
    const iframeMutationObserver = new MutationObserver(() => {
      this.#syncIframeShields();
    });
    this.#iframeMutationObserver = iframeMutationObserver;
    iframeMutationObserver.observe(documentValue, { childList: true, subtree: true });
  }

  #deactivate(): void {
    if (!this.#active) {
      return;
    }
    this.#active = false;
    const documentValue = this.windowValue.document;
    documentValue.removeEventListener("pointermove", this.#onPointerMove, true);
    documentValue.removeEventListener("pointerdown", this.#onPointerDown, true);
    documentValue.removeEventListener("click", this.#onClick, true);
    this.#iframeMutationObserver?.disconnect();
    this.#iframeMutationObserver = null;
    this.#clearIframeShields();
    if (this.#hoverFrame !== null) {
      this.windowValue.cancelAnimationFrame(this.#hoverFrame);
      this.#hoverFrame = null;
    }
    this.#hoverElement = null;
    this.#capture = null;
    if (this.#selectedElement === null) {
      this.#overlay.clear();
    } else {
      this.#overlay.highlight(this.#selectedElement);
    }
  }

  readonly #onPointerMove = (event: PointerEvent): void => {
    const hit = this.#hitElement(event);
    if (hit === null || hit === this.#hoverElement) {
      return;
    }
    this.#hoverElement = hit;
    if (this.#hoverFrame !== null) {
      return;
    }
    this.#hoverFrame = this.windowValue.requestAnimationFrame(() => {
      this.#hoverFrame = null;
      const element = this.#hoverElement;
      if (element === null) {
        return;
      }
      const ladder = candidateLadderFromElement(element);
      const recommended = ladder?.candidates[ladder.recommended_index]?.element;
      if (recommended !== undefined) {
        this.#overlay.highlight(recommended);
      }
    });
  };

  readonly #onPointerDown = (event: PointerEvent): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  readonly #onClick = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const hit = this.#hitElement(event);
    if (hit === null) {
      return;
    }
    const ladder = candidateLadderFromElement(hit);
    if (ladder === null) {
      this.#send("unavailable", { reason: "This element cannot be inspected" });
      return;
    }
    const captureId = crypto.randomUUID();
    this.#capture = { id: captureId, ladder };
    const recommended = ladder.candidates[ladder.recommended_index]?.element;
    if (recommended !== undefined) {
      this.#overlay.highlight(recommended);
    }
    this.#send("candidates", {
      capture_id: captureId,
      recommended_index: ladder.recommended_index,
      items: ladder.candidates.map((candidate) => candidate.summary),
    });
  };

  readonly #onViewportChanged = (): void => {
    this.#overlay.refresh();
    for (const [iframe, shield] of this.#iframeShields) {
      this.#positionIframeShield(iframe, shield.surface);
    }
  };

  #hitElement(event: Event): Element | null {
    const eventElement = event
      .composedPath()
      .find((item): item is Element => item instanceof Element);
    const shieldedIframe =
      eventElement === undefined ? undefined : this.#iframeShieldTargets.get(eventElement);
    return shieldedIframe ?? eventHitElement(event);
  }

  #iframeElements(): HTMLIFrameElement[] {
    const result: HTMLIFrameElement[] = [];
    const roots: ParentNode[] = [this.windowValue.document];
    while (roots.length > 0) {
      const root = roots.shift();
      if (root === undefined) {
        break;
      }
      for (const element of root.querySelectorAll("*")) {
        if (element instanceof HTMLIFrameElement) {
          result.push(element);
        }
        if (element.shadowRoot !== null) {
          roots.push(element.shadowRoot);
        }
      }
    }
    return result;
  }

  #syncIframeShields(): void {
    const current = new Set(this.#iframeElements());
    for (const [iframe, shield] of this.#iframeShields) {
      if (!current.has(iframe) || !iframe.isConnected) {
        shield.resizeObserver.disconnect();
        shield.surface.remove();
        this.#iframeShields.delete(iframe);
      }
    }
    for (const iframe of current) {
      if (this.#iframeShields.has(iframe)) {
        const currentShield = this.#iframeShields.get(iframe);
        if (currentShield !== undefined) {
          this.#positionIframeShield(iframe, currentShield.surface);
        }
        continue;
      }
      if (iframe.closest('[data-tutti-inspect="off"]') !== null) {
        continue;
      }
      const surface = this.windowValue.document.createElement("div");
      surface.setAttribute(INSPECTOR_OWNED_ATTRIBUTE, "true");
      surface.setAttribute("aria-hidden", "true");
      surface.style.position = "fixed";
      surface.style.background = "transparent";
      surface.style.pointerEvents = "auto";
      surface.style.zIndex = "2147483646";
      (topLayerContainer(iframe) ?? this.windowValue.document.body).append(surface);
      const resizeObserver = new ResizeObserver(() => {
        this.#positionIframeShield(iframe, surface);
      });
      resizeObserver.observe(iframe);
      this.#iframeShields.set(iframe, { surface, resizeObserver });
      this.#iframeShieldTargets.set(surface, iframe);
      this.#positionIframeShield(iframe, surface);
    }
  }

  #positionIframeShield(iframe: HTMLIFrameElement, surface: HTMLDivElement): void {
    const rect = iframe.getBoundingClientRect();
    surface.style.display =
      iframe.isConnected && rect.width >= 1 && rect.height >= 1 ? "block" : "none";
    surface.style.top = `${rect.top}px`;
    surface.style.left = `${rect.left}px`;
    surface.style.width = `${rect.width}px`;
    surface.style.height = `${rect.height}px`;
  }

  #clearIframeShields(): void {
    for (const shield of this.#iframeShields.values()) {
      shield.resizeObserver.disconnect();
      shield.surface.remove();
    }
    this.#iframeShields.clear();
  }

  #observeSelectedElement(): void {
    this.#mutationObserver?.disconnect();
    this.#mutationObserver = new MutationObserver(() => {
      if (this.#selectedElement?.isConnected !== false || this.#selectedTarget === null) {
        return;
      }
      const resolution = resolveArtifactTarget(this.windowValue.document, this.#selectedTarget);
      if (resolution.status === "exact" || resolution.status === "context_only") {
        this.#selectedElement = resolution.element;
        this.#overlay.highlight(resolution.element);
      } else {
        this.#selectedElement = null;
        this.#overlay.clear();
      }
      this.#send("resolution", { status: resolution.status });
    });
    this.#mutationObserver.observe(this.windowValue.document, {
      subtree: true,
      childList: true,
    });
  }

  #checkDocumentUrl(): void {
    const documentUrl = currentArtifactDocumentUrl(this.windowValue.location);
    if (documentUrl === this.#lastDocumentUrl) {
      return;
    }
    this.#lastDocumentUrl = documentUrl;
    this.#send("document_changed", { document_url: documentUrl });
  }

  #send<TType extends string, TPayload>(
    type: TType,
    payload: TPayload,
    requestId?: string,
  ): void {
    if (this.#port === null || this.#channelId === null) {
      return;
    }
    this.#port.postMessage(
      createArtifactInspectorEnvelope({
        channelId: this.#channelId,
        type,
        payload,
        ...(requestId === undefined ? {} : { requestId }),
      }),
    );
  }
}

export function installArtifactInspectorBridge(
  windowValue: Window = window,
  controllerOrigins: readonly string[] = [],
): ArtifactInspectorBridge {
  const bridge = new ArtifactInspectorBridge(windowValue, controllerOrigins);
  bridge.install();
  return bridge;
}
