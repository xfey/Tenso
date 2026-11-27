import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.js";
import { tuttiFaviconUrl } from "./ui/brand-assets.js";

function installFavicon(href: string) {
  const existing = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const link = existing ?? document.createElement("link");
  link.rel = "icon";
  link.type = "image/png";
  link.sizes = "1024x1024";
  link.href = href;
  if (existing === null) {
    document.head.append(link);
  }
}

installFavicon(tuttiFaviconUrl);

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
