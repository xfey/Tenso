import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fitsModelInput, modelInputBudget, splitModelSource } from "../input-budget.js";
import { prepareModelSourceInput } from "./source-input.js";

describe("lossless model source input", () => {
  it("retains Unicode, middle constraints and the final correction across chunks", () => {
    const source =
      "需求开始\n" +
      "中文🙂".repeat(25_000) +
      "中间要求不能省略\n" +
      "中文🙂".repeat(25_000) +
      "最终修正";
    const parts = splitModelSource(source);
    expect(parts.join("")).toBe(source);
    expect(parts.every((part) => Buffer.byteLength(part) <= 16_000)).toBe(true);
    expect(parts.every((part) => !part.includes("\ufffd"))).toBe(true);
    expect(modelInputBudget(32_000)).toBe(22_400);
    expect(fitsModelInput("x".repeat(56_001))).toBe(false);
    const root = mkdtempSync(join(tmpdir(), "tenso-source-input-test-"));
    try {
      expect(prepareModelSourceInput("short", root)).toEqual({ prompt: "short", chunked: false });
      const prepared = prepareModelSourceInput(source, root);
      expect(prepared.chunked).toBe(true);
      expect(fitsModelInput(prepared.prompt)).toBe(true);
      const files = readdirSync(join(root, "source-input")).sort(
        (a, b) => parseInt(a) - parseInt(b),
      );
      expect(
        files.map((file) => readFileSync(join(root, "source-input", file), "utf8")).join(""),
      ).toBe(source);
      expect(statSync(join(root, "source-input", "1.txt")).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
