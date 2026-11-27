import { describe, expect, it } from "vitest";
import { createRelayProjectRef } from "../../ids/index.js";
import {
  parseFeishuConnectionInput,
  isFeishuConnectionProjection,
  isFeishuConnectionBootstrap,
} from "./feishu-connections.js";
const code = "ABCDEFGHIJKLMNOPQRST";
describe("Feishu connection contract", () => {
  it.each([
    code,
    code.toLowerCase(),
    ` /tenso connect ${code} `,
    `/TENSO\tCONNECT\t${code.toLowerCase()}\n`,
  ])("accepts only the fixed input format: %s", (input) =>
    expect(parseFeishuConnectionInput(input)).toBe(code),
  );
  it.each([
    "",
    `/tenso connect`,
    `${code}8`,
    code.slice(1),
    `${code}; ls`,
    `${code}\n${code}`,
    `please connect ${code}`,
    `/tenso connect ${code} extra`,
    `/tutti connect ${code}`,
    `/TUTTI CONNECT ${code}`,
    "x".repeat(257),
  ])("rejects non-codes", (input) => expect(parseFeishuConnectionInput(input)).toBeNull());
  it("validates exact navigation without granting credentials", () => {
    expect(isFeishuConnectionProjection({ kind: "unbound" })).toBe(true);
    expect(
      isFeishuConnectionProjection({ kind: "bound", relay_project_ref: createRelayProjectRef() }),
    ).toBe(true);
    expect(isFeishuConnectionProjection({ kind: "unbound", cookie: "x" })).toBe(false);
    expect(isFeishuConnectionProjection({ kind: "bound", relay_project_ref: "bad" })).toBe(false);
    expect(
      isFeishuConnectionBootstrap({
        app_id: "cli_fixture",
        state: "a".repeat(43),
        expires_at: "2026-09-11T00:05:00.000Z",
      }),
    ).toBe(true);
    expect(
      isFeishuConnectionBootstrap({
        app_id: "cli_fixture",
        state: "a".repeat(43),
        expires_at: "bad",
      }),
    ).toBe(false);
  });
});
