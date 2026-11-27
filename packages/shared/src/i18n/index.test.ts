import { expect, it } from "vitest";
import { createUiTranslator, translateUi } from "./index.js";

it("keeps user/project/model text and interpolation values opaque", () => {
  const t = createUiTranslator("zh-Hans");
  const name = "New project <script> {0} / 客户项目";
  expect(t("Saved in {0}", { "0": name })).toBe(`保存于 ${name}`);
  expect(translateUi("en", "Saved in {0}", { "0": name })).toBe(`Saved in ${name}`);
  expect(t("Unregistered technical text")).toBe("Unregistered technical text");
  expect(t.locale).toBe("zh-Hans");
});
