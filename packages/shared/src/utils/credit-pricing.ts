/** Integer microcredits; reference value is CNY 1 = 100 Credits. No wallet state. */
export const CREDIT_PRICING_VERSION = "tenso-credit-20261013" as const;
export const MICROCREDITS_PER_CREDIT = 1_000_000;
export const CREDITS_PER_CNY = 100;
// Historical quotes stay reproducible; these tables never reprice wallet records.
const CREDIT_RATE_VERSIONS = Object.freeze({
  "tenso-credit-20261012": Object.freeze({
    "deepseek-v4-flash": Object.freeze({ input: 900, cached: 30, output: 2700 }),
    "deepseek-v4-1-flash": Object.freeze({ input: 600, cached: 12, output: 2400 }),
  }),
  "tenso-credit-20261013": Object.freeze({
    "deepseek-v4-flash": Object.freeze({ input: 450, cached: 15, output: 1350 }),
    "deepseek-v4-1-flash": Object.freeze({ input: 300, cached: 6, output: 1200 }),
  }),
});
export type CreditPricingVersion = keyof typeof CREDIT_RATE_VERSIONS;
export const CREDIT_RATES = CREDIT_RATE_VERSIONS[CREDIT_PRICING_VERSION];
export type CreditModel = keyof typeof CREDIT_RATES;
export type CreditTokenUsage = {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
};
export function quoteMicrocredits(
  model: CreditModel,
  usage: CreditTokenUsage,
  version: CreditPricingVersion = CREDIT_PRICING_VERSION,
): number {
  if (!Object.hasOwn(CREDIT_RATE_VERSIONS, version)) throw new Error("credit_pricing_unknown");
  const rates = CREDIT_RATE_VERSIONS[version];
  const rate = Object.hasOwn(rates, model) ? rates[model] : undefined;
  if (
    !rate ||
    Object.values(usage).some((n) => !Number.isSafeInteger(n) || n < 0) ||
    usage.cached_input_tokens > usage.input_tokens
  )
    throw new Error("credit_usage_invalid");
  const amount =
    BigInt(usage.input_tokens - usage.cached_input_tokens) * BigInt(rate.input) +
    BigInt(usage.cached_input_tokens) * BigInt(rate.cached) +
    BigInt(usage.output_tokens) * BigInt(rate.output);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("credit_amount_overflow");
  return Number(amount);
}
export function formatCredits(microcredits: number | bigint, locale: string): string {
  if (typeof microcredits === "number" && !Number.isSafeInteger(microcredits))
    throw new Error("credit_amount_invalid");
  const amount = BigInt(microcredits);
  // Display only: truncate toward zero, never change stored microcredits or each request's cost.
  return (amount / BigInt(MICROCREDITS_PER_CREDIT)).toLocaleString(locale);
}
