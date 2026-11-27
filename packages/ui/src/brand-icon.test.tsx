import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BrandIcon } from "./index.js";

it("renders the original brand as a contained mask in a shared compact slot", () => {
  const markup = renderToStaticMarkup(<BrandIcon src="/assets/Tenso.svg" label="Tenso" />);
  expect(markup).toContain('class="brand-icon"');
  expect(markup).toContain('aria-label="Tenso"');
  expect(markup).toContain('role="img"');
  expect(markup).toContain("mask-image:url(&quot;/assets/Tenso.svg&quot;)");
  expect(markup).not.toContain("<img");
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const block = (css: string) => css.match(/\.brand-icon \{[^}]+\}/u)?.[0];
  const runtime = block(read("./styles/foundations.css"));
  expect(runtime).toBeDefined();
  expect(runtime).toContain("width: var(--size-brand-icon, 32px)");
  expect(runtime).toContain("height: var(--size-brand-icon, 32px)");
  expect(runtime).toContain("mask-size: contain");
  expect(runtime).not.toMatch(/filter|transform/u);
});
