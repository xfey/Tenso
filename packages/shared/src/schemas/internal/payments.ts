import { Type, type Static } from "@sinclair/typebox";
import { RelayAccountRefSchema, IdempotencyKeySchema } from "../domain/index.js";
import {
  PaymentCreateSchema,
  PaymentOrderRefSchema,
  PaymentAmountSchema,
} from "../api/payments.js";

const common = {
  version: Type.Literal(1),
  issuer: Type.String({ minLength: 1, maxLength: 200 }),
  account_ref: RelayAccountRefSchema,
  nonce: IdempotencyKeySchema,
  issued_at: Type.Integer({ minimum: 0 }),
  expires_at: Type.Integer({ minimum: 0 }),
};
export const BillingAuthoritySchema = Type.Object(
  {
    ...common,
    audience: Type.Literal("tenso-billing-account"),
    operation: Type.Union([
      Type.Object({ kind: Type.Literal("list") }, { additionalProperties: false }),
      Type.Object(
        { kind: Type.Literal("create"), ...PaymentCreateSchema.properties },
        { additionalProperties: false },
      ),
      Type.Object(
        { kind: Type.Literal("read"), order_ref: PaymentOrderRefSchema },
        { additionalProperties: false },
      ),
    ]),
  },
  { additionalProperties: false },
);
export const PaidCreditAuthoritySchema = Type.Object(
  {
    ...common,
    audience: Type.Literal("tenso-paid-credit"),
    operation: Type.Union([
      Type.Object({ kind: Type.Literal("prepare") }, { additionalProperties: false }),
      Type.Object(
        {
          kind: Type.Literal("credit"),
          order_ref: PaymentOrderRefSchema,
          amount_fen: PaymentAmountSchema,
          partner_order_id: Type.String({ minLength: 1, maxLength: 256 }),
        },
        { additionalProperties: false },
      ),
    ]),
  },
  { additionalProperties: false },
);
export const PaidCreditResultSchema = Type.Object(
  {
    account_ref: RelayAccountRefSchema,
    state: Type.Union([Type.Literal("ready"), Type.Literal("confirmed")]),
    order_ref: Type.Union([PaymentOrderRefSchema, Type.Null()]),
    microcredits: Type.Integer({ minimum: 0, maximum: 10_000_000_000 }),
  },
  { additionalProperties: false },
);
export type BillingAuthority = Static<typeof BillingAuthoritySchema>;
export type PaidCreditAuthority = Static<typeof PaidCreditAuthoritySchema>;
export type PaidCreditResult = Static<typeof PaidCreditResultSchema>;
