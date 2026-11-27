import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { createUiTranslator, zhHans } from "@tutti/shared/i18n";
import { runtimeActionDetailText } from "./ui/mappers/runtime-action-text.js";

it("localizes fixed Host runtime details without changing technical parameters", () => {
  const zh = createUiTranslator("zh-Hans");
  const en = createUiTranslator("en");
  const source = readFileSync(
    new URL("../../server/src/providers/openai/app-server/runtime-telemetry.ts", import.meta.url),
    "utf8",
  );
  const file = ts.createSourceFile("runtime-telemetry.ts", source, ts.ScriptTarget.Latest, true);
  const details = new Set<string>();
  const visit = (node: ts.Node) => {
    if (
      ts.isPropertyAssignment(node) &&
      ["detail", "completionDetail"].includes(node.name.getText(file)) &&
      ts.isStringLiteral(node.initializer)
    ) {
      details.add(node.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  expect(details.size).toBeGreaterThan(15);
  for (const detail of details) {
    expect(runtimeActionDetailText(detail, zh), detail).not.toBe(detail);
    expect(runtimeActionDetailText(detail, en), detail).toBe(detail);
  }
  expect(runtimeActionDetailText("Evaluating command output", zh)).toBe("正在分析命令执行结果");
  expect(runtimeActionDetailText("Reading docs/Planning the next change {target}.md", zh)).toBe(
    "正在读取 docs/Planning the next change {target}.md",
  );
  expect(runtimeActionDetailText("Using mcp/docs.search", zh)).toBe("正在使用 mcp/docs.search");
  expect(runtimeActionDetailText("Running tests for @team/project", zh)).toBe(
    "正在测试 @team/project",
  );
  expect(runtimeActionDetailText("A future Host action", zh)).toBe("A future Host action");
});

it("registers every explicit Web and native fixed-copy key", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  // UI-only registration audit, not a scan/rewrite of prompts or user content.
  const paths = globSync(["apps/web/src/**/*.{ts,tsx}", "packages/ui/src/**/*.{ts,tsx}"], {
    cwd: root,
  }).filter((path) => !path.includes(".test."));
  const missing = new Set<string>();
  for (const path of paths) {
    const file = ts.createSourceFile(
      path,
      readFileSync(`${root}/${path}`, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ["t", "cardText"].includes(node.expression.getText())) {
        const source = node.arguments[0];
        if (source && ts.isStringLiteral(source) && !Object.hasOwn(zhHans, source.text))
          missing.add(`${path}: ${source.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  for (const path of globSync("apps/desktop/Sources/*.swift", { cwd: root })) {
    const source = readFileSync(`${root}/${path}`, "utf8");
    for (const match of source.matchAll(/NativeLanguage\.text\("([^"\n]*)"\)/gu)) {
      if (!Object.hasOwn(zhHans, match[1]!)) missing.add(`${path}: ${match[1]}`);
    }
  }
  const catalog = JSON.parse(
    readFileSync(`${root}/packages/shared/src/domain/skill-catalog.json`, "utf8"),
  ) as Array<Record<string, string>>;
  for (const skill of catalog)
    for (const key of ["title", "summary", "description", "requirements"]) {
      const source = skill[key];
      if (source && !Object.hasOwn(zhHans, source)) missing.add(`skill catalog: ${source}`);
    }
  expect(paths.length).toBeGreaterThan(100);
  expect([...missing]).toEqual([]);
  for (const [source, translation] of Object.entries(zhHans)) {
    expect(translation.trim(), source).not.toBe("");
    const sourceKeys = new Set([...source.matchAll(/\{(\w+)\}/gu)].map((match) => match[1]));
    for (const match of translation.matchAll(/\{(\w+)\}/gu))
      expect(sourceKeys.has(match[1]), source).toBe(true);
  }
});
