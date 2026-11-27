import { describe, expect, it } from "vitest";

import { compareExactSemver, parseExactSemver } from "./semver.js";

function exact(value: string) {
  const parsed = parseExactSemver(value);
  if (parsed === null) {
    throw new Error(`Invalid test SemVer: ${value}`);
  }
  return parsed;
}

describe("exact SemVer", () => {
  it("accepts exact SemVer and rejects ranges, whitespace, and leading zeroes", () => {
    expect(parseExactSemver("1.2.3")).toBe("1.2.3");
    expect(parseExactSemver("1.2.3-beta.1+build.5")).toBe("1.2.3-beta.1+build.5");
    expect(parseExactSemver(" 1.2.3")).toBeNull();
    expect(parseExactSemver("v1.2.3")).toBeNull();
    expect(parseExactSemver("^1.2.3")).toBeNull();
    expect(parseExactSemver("1.02.3")).toBeNull();
    expect(parseExactSemver("1.2.3-01")).toBeNull();
  });

  it("implements SemVer precedence including prerelease identifiers", () => {
    expect(compareExactSemver(exact("1.0.0"), exact("1.0.0+build.2"))).toBe(0);
    expect(compareExactSemver(exact("1.0.0-alpha.2"), exact("1.0.0-alpha.10"))).toBeLessThan(0);
    expect(compareExactSemver(exact("1.0.0-alpha"), exact("1.0.0"))).toBeLessThan(0);
    expect(compareExactSemver(exact("10.0.0"), exact("2.999.999"))).toBeGreaterThan(0);
  });
});
