import { expect, it, vi } from "vitest";
import { createIdempotencyKey, createPaymentOrderRef } from "@tutti/shared/ids";
import type { PaymentOrder } from "@tutti/shared/schemas/api";
import { createPayment, readPayment, readPayments } from "./payments.js";
import type { TuttiApiFetch } from "./http.js";

it("keeps purchase intent stable and validates returned order/amount instead of accepting arbitrary JSON", async () => {
  const row: PaymentOrder = {
    order_ref: createPaymentOrderRef(),
    amount_fen: 10,
    microcredits: 10_000_000,
    status: "creating",
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 1200_000).toISOString(),
    paid_at: null,
    credited_at: null,
    payment_url: null,
  };
  const fetch = vi.fn<TuttiApiFetch>(() => Promise.resolve(new Response(JSON.stringify(row))));
  const transport = { baseUrl: "https://payments.test", fetch };
  const command = { request_ref: createIdempotencyKey(), amount_fen: 10 as const };
  await expect(createPayment(transport, command)).resolves.toEqual(row);
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    method: "POST",
    credentials: "include",
    body: JSON.stringify(command),
  });
  await expect(readPayment(transport, createPaymentOrderRef())).rejects.toMatchObject({
    code: "response_parse_error",
  });
  await expect(createPayment(transport, { ...command, amount_fen: 2000 })).rejects.toMatchObject({
    code: "response_parse_error",
  });
  await expect(readPayments(transport)).rejects.toMatchObject({ code: "response_parse_error" });
  fetch.mockRejectedValueOnce(new Error("private transport details"));
  await expect(createPayment(transport, command)).rejects.toMatchObject({ code: "network_error" });
  await createPayment(transport, command);
  expect(fetch.mock.calls.at(-1)?.[1]?.body).toBe(JSON.stringify(command));
});
