import { TuttiApiError } from "./errors.js";
import { createRelayApiClientFromRelay, type TuttiApiClientOptions } from "./relay.js";
import type { EmailLoginVerifyPayload, GetMeResponse } from "./types.js";

function mayHaveCompleted(error: unknown): boolean {
  if (!(error instanceof TuttiApiError)) return true;
  const details = error.details;
  return (
    error.statusCode === 0 ||
    error.statusCode >= 500 ||
    error.code === "response_parse_error" ||
    (error.statusCode === 409 &&
      typeof details === "object" &&
      details !== null &&
      "reason_code" in details &&
      details.reason_code === "login_code_consumed")
  );
}

// Never retry an OTP mutation. A lost response can only restore existing, matching authority.
export async function verifyEmailLoginOrRestoreSession(
  options: TuttiApiClientOptions,
  payload: EmailLoginVerifyPayload,
  expectedEmail: string,
): Promise<GetMeResponse> {
  const relay = createRelayApiClientFromRelay(options);
  try {
    const response = await relay.verifyEmailLogin(payload);
    if (response.result === undefined) throw new Error("Login response was not returned");
    return response.result;
  } catch (error) {
    if (!mayHaveCompleted(error)) throw error;
    const current = await relay.getMe().catch(() => null);
    if (
      current !== null &&
      current.account.email.trim().toLowerCase() === expectedEmail.trim().toLowerCase()
    ) {
      return current;
    }
    throw error;
  }
}
