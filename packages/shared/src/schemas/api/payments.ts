import { Type, type Static } from "@sinclair/typebox";
import { ID_PREFIXES, ULID_BODY_PATTERN } from "../../ids/index.js";
import { IdempotencyKeySchema, IsoDateTimeStringSchema } from "../domain/index.js";

export const PaymentOrderRefSchema = Type.String({
  pattern: `^${ID_PREFIXES.paymentOrder}${ULID_BODY_PATTERN}$`,
});
export const PaymentAmountSchema = Type.Union([
  Type.Literal(10),
  Type.Literal(2000),
  Type.Literal(5000),
  Type.Literal(10000),
]);
export const PaymentCreateSchema = Type.Object(
  { request_ref: IdempotencyKeySchema, amount_fen: PaymentAmountSchema },
  { additionalProperties: false },
);
export const PaymentOrderSchema = Type.Object(
  {
    order_ref: PaymentOrderRefSchema,
    amount_fen: PaymentAmountSchema,
    microcredits: Type.Integer({ minimum: 1, maximum: 10_000_000_000 }),
    status: Type.Union(
      (
        [
          "creating",
          "pending",
          "expired",
          "crediting",
          "credited",
          "review",
          "unavailable",
        ] as const
      ).map((s) => Type.Literal(s)),
    ),
    created_at: IsoDateTimeStringSchema,
    expires_at: IsoDateTimeStringSchema,
    paid_at: Type.Union([IsoDateTimeStringSchema, Type.Null()]),
    credited_at: Type.Union([IsoDateTimeStringSchema, Type.Null()]),
    payment_url: Type.Union([Type.String({ minLength: 1, maxLength: 16384 }), Type.Null()]),
  },
  { additionalProperties: false },
);
export const PaymentAccountSchema = Type.Object(
  {
    enabled: Type.Boolean(),
    offers: Type.Array(
      Type.Object(
        {
          amount_fen: PaymentAmountSchema,
          microcredits: Type.Integer({ minimum: 1, maximum: 10_000_000_000 }),
        },
        { additionalProperties: false },
      ),
      { maxItems: 4 },
    ),
    orders: Type.Array(PaymentOrderSchema, { maxItems: 50 }),
    has_more: Type.Boolean(),
    server_time: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export type PaymentOrder = Static<typeof PaymentOrderSchema>;
export type PaymentAccount = Static<typeof PaymentAccountSchema>;
export type PaymentCreate = Static<typeof PaymentCreateSchema>;
export type PaymentAmount = Static<typeof PaymentAmountSchema>;
