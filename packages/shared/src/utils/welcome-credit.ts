/** One registration gift per verified account; consumption pricing is independent. */
export const WELCOME_CREDIT_MICROCREDITS = 1_000_000_000;
export const WELCOME_CREDIT_REASON = "welcome_budget_10_cny";
export const welcomeCreditOperation = (accountRef: string): string => `welcome-v1-${accountRef}`;

/** Old receipts remain valid when delivery resumes after a pricing change. */
export function isWelcomeCreditReceipt(microcredits: number, reason: string | null): boolean {
  return (
    (microcredits === WELCOME_CREDIT_MICROCREDITS && reason === WELCOME_CREDIT_REASON) ||
    (microcredits === 500_000_000 && reason === "welcome_budget_5_cny") ||
    (microcredits === 1_000_000_000 && reason === "welcome_10_cny") ||
    (microcredits === 800_000_000 && reason === "welcome_8_cny")
  );
}
