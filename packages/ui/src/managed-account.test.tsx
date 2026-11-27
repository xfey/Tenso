import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ProductDisclosure } from "./index.js";

it("keeps account Security initially closed and the setup steps evenly sized", () => {
  const markup = renderToStaticMarkup(
    <ProductDisclosure title="Security">Computer access</ProductDisclosure>,
  );
  expect(markup).toContain('<details class="local-console-field-group product-disclosure">');
  expect(markup).toContain("<summary>Security</summary>");
  expect(markup).not.toMatch(/<details[^>]*\sopen/u);
  const runtime = readFileSync(new URL("./styles/product-pages.css", import.meta.url), "utf8");
  const unified = (css: string) => css.slice(css.indexOf("/* Unified account home:"));
  expect(unified(runtime)).toContain(".product-entry-dialog-card[hidden],");
  for (const css of [runtime]) {
    const steps = css.match(/\.local-console-create-steps \{[^}]+\}/u)?.[0];
    expect(steps).toContain("grid-auto-flow: column");
    expect(steps).toContain("grid-auto-columns: minmax(0, 1fr)");
    expect(steps).not.toContain("repeat(5");
  }
});
