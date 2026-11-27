import type { PaymentAccount, PaymentOrder, PaymentCreate } from "@tutti/shared/schemas/api";
import { PaymentAccountSchema, PaymentOrderSchema } from "@tutti/shared/schemas/api";
import { Value } from "@sinclair/typebox/value";
import { TuttiApiError } from "./errors.js";
import { requestJson, type ApiClientTransport } from "./http.js";

function invalidResponse(): never {
  throw new TuttiApiError({
    message: "Invalid payment response",
    statusCode: 502,
    code: "response_parse_error",
    retryable: true,
    details: { reason_code: "payments_unavailable" },
  });
}
export async function readPayments(
  transport: ApiClientTransport,
  signal?: AbortSignal,
): Promise<PaymentAccount> {
  const value: unknown = await requestJson(transport, "/api/v1/account/payments", {
    ...(signal ? { signal } : {}),
    requireJsonResponse: true,
  });
  if (!Value.Check(PaymentAccountSchema, value)) invalidResponse();
  return value;
}
export async function readPayment(
  transport: ApiClientTransport,
  ref: string,
  signal?: AbortSignal,
): Promise<PaymentOrder> {
  const value: unknown = await requestJson(
    transport,
    `/api/v1/account/payments/${encodeURIComponent(ref)}`,
    {
      ...(signal ? { signal } : {}),
      requireJsonResponse: true,
    },
  );
  if (!Value.Check(PaymentOrderSchema, value) || value.order_ref !== ref) invalidResponse();
  return value;
}
export async function createPayment(
  transport: ApiClientTransport,
  body: PaymentCreate,
): Promise<PaymentOrder> {
  const value: unknown = await requestJson(transport, "/api/v1/account/payments", {
    method: "POST",
    body,
    requireJsonResponse: true,
  });
  if (!Value.Check(PaymentOrderSchema, value) || value.amount_fen !== body.amount_fen)
    invalidResponse();
  return value;
}
export type {
  PaymentAccount,
  PaymentOrder,
  PaymentCreate,
  PaymentAmount,
} from "@tutti/shared/schemas/api";
