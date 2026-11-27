import { describe, expect, it } from "vitest";
import { noticeLocale } from "./notice-locale.js";

describe("static notice locale", () => {
  it.each([
    [undefined, "en"],
    ["", "en"],
    ["bad locale", "en"],
    ["en-US", "en"],
    ["ja", "en"],
    ["zh", "zh-Hans"],
    ["zh-CN", "zh-Hans"],
    ["zh-SG", "zh-Hans"],
    ["zh-TW", "zh-Hant"],
    ["zh-HK", "zh-Hant"],
    ["zh-MO", "zh-Hant"],
    ["zh-Hans-TW", "zh-Hans"],
    ["zh-Hant-CN", "zh-Hant"],
  ])("maps %s to %s without inspecting message text", (input, expected) => {
    expect(noticeLocale(input)).toBe(expected);
  });
});
