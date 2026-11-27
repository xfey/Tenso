import { describe, expect, it } from "vitest";
import {
  CREDIT_PRICING_VERSION,
  quoteMicrocredits,
  formatCredits,
  type CreditModel,
  type CreditPricingVersion,
} from "./credit-pricing.js";
describe("versioned credit pricing", () => {
  it("halves the sample's 3x quote while keeping historical quotes reproducible", () => {
    const usage = { input_tokens: 429330, cached_input_tokens: 318720, output_tokens: 20258 };
    expect(CREDIT_PRICING_VERSION).toBe("tenso-credit-20261013");
    expect(quoteMicrocredits("deepseek-v4-flash", usage)).toBe(81903600);
    expect(quoteMicrocredits("deepseek-v4-1-flash", usage)).toBe(59404920);
    expect(formatCredits(59404920, "en-US")).toBe("59");
    expect(quoteMicrocredits("deepseek-v4-flash", usage, "tenso-credit-20261012")).toBe(163807200);
    expect(quoteMicrocredits("deepseek-v4-1-flash", usage, "tenso-credit-20261012")).toBe(
      118809840,
    );
  });
  it.each([
    ["deepseek-v4-flash", 450, 15, 1350],
    ["deepseek-v4-1-flash", 300, 6, 1200],
  ] as const)(
    "quotes each million-token category at 1.5x for %s",
    (model, input, cached, output) => {
      expect(
        quoteMicrocredits(model, {
          input_tokens: 1000000,
          cached_input_tokens: 0,
          output_tokens: 0,
        }),
      ).toBe(input * 1000000);
      expect(
        quoteMicrocredits(model, {
          input_tokens: 1000000,
          cached_input_tokens: 1000000,
          output_tokens: 0,
        }),
      ).toBe(cached * 1000000);
      expect(
        quoteMicrocredits(model, {
          input_tokens: 0,
          cached_input_tokens: 0,
          output_tokens: 1000000,
        }),
      ).toBe(output * 1000000);
    },
  );
  it("preserves tiny requests instead of rounding each request up", () => {
    expect(
      quoteMicrocredits("deepseek-v4-1-flash", {
        input_tokens: 1,
        cached_input_tokens: 1,
        output_tokens: 0,
      }),
    ).toBe(6);
  });
  it("truncates only display values and preserves signed and large integer precision", () => {
    expect(formatCredits(999999, "en-US")).toBe("0");
    expect(formatCredits(1999999, "en-US")).toBe("1");
    expect(formatCredits(-999999, "en-US")).toBe("0");
    expect(formatCredits(4999, "en-US")).toBe("0");
    expect(formatCredits(5000, "zh-CN")).toBe("0");
    expect(formatCredits(-118809840, "en-US")).toBe("-118");
    expect(formatCredits(90071992547409914999n, "en-US")).toBe("90,071,992,547,409");
    expect(() => formatCredits(Number.MAX_SAFE_INTEGER + 1, "en-US")).toThrow();
  });
  it("rejects impossible, fractional and overflowing usage", () => {
    for (const usage of [
      { input_tokens: 1, cached_input_tokens: 2, output_tokens: 0 },
      { input_tokens: 1.1, cached_input_tokens: 0, output_tokens: 0 },
      { input_tokens: Number.MAX_SAFE_INTEGER, cached_input_tokens: 0, output_tokens: 0 },
    ])
      expect(() => quoteMicrocredits("deepseek-v4-1-flash", usage)).toThrow();
  });
  it("does not silently substitute the current rate for an unknown version or model", () => {
    const usage = { input_tokens: 1, cached_input_tokens: 0, output_tokens: 0 };
    expect(() =>
      quoteMicrocredits("deepseek-v4-flash", usage, "unknown" as CreditPricingVersion),
    ).toThrow("credit_pricing_unknown");
    expect(() => quoteMicrocredits("constructor" as CreditModel, usage)).toThrow(
      "credit_usage_invalid",
    );
  });
});
