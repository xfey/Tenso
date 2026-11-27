import { Type, type Static } from "@sinclair/typebox";
import { RelayAccountRefSchema, IdempotencyKeySchema } from "../domain/index.js";
import { ManagedAccountUsageSchema } from "../api/managed-account.js";

const operator = Type.String({ pattern: "^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$" });
export const CreditOperationSchema = Type.Union([
  Type.Object({ kind: Type.Literal("inspect") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("welcome_grant") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("beta_grant"), operator }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("compensation"),
      operator,
      operation_ref: Type.String({ pattern: "^comp-[a-zA-Z0-9_-]{16,70}$" }),
      microcredits: Type.Integer({ minimum: 1, maximum: 1_000_000_000_000 }),
      reason: Type.Union([Type.Literal("service_failure"), Type.Literal("usage_adjustment")]),
    },
    { additionalProperties: false },
  ),
]);
export const CreditOperatorAuthoritySchema = Type.Object(
  {
    version: Type.Literal(1),
    audience: Type.Literal("tenso-credit-operator"),
    issuer: Type.String({ minLength: 1, maxLength: 200 }),
    account_ref: RelayAccountRefSchema,
    operation: CreditOperationSchema,
    nonce: IdempotencyKeySchema,
    issued_at: Type.Integer({ minimum: 0 }),
    expires_at: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type CreditOperation = Static<typeof CreditOperationSchema>;
export type CreditOperatorAuthority = Static<typeof CreditOperatorAuthoritySchema>;

export const CreditOperatorResultSchema = Type.Object(
  {
    account_ref: RelayAccountRefSchema,
    mode: Type.Union([
      Type.Literal("not_initialized"),
      Type.Literal("legacy"),
      Type.Literal("credits"),
    ]),
    usage: ManagedAccountUsageSchema,
    grants: Type.Array(
      Type.Object(
        {
          operation_ref: Type.String({ minLength: 16, maxLength: 80 }),
          microcredits: Type.Integer({ minimum: 1, maximum: 1_000_000_000_000 }),
          source: Type.Union([
            Type.Literal("trial"),
            Type.Literal("compensation"),
            Type.Literal("purchase"),
          ]),
          state: Type.Union([
            Type.Literal("prepared"),
            Type.Literal("creating"),
            Type.Literal("redeeming"),
            Type.Literal("confirmed"),
          ]),
          created_at: Type.Integer({ minimum: 0 }),
          confirmed_at: Type.Union([Type.Null(), Type.Integer({ minimum: 0 })]),
          operator: Type.Union([Type.Null(), operator]),
          reason: Type.Union([
            Type.Null(),
            Type.Literal("beta_100_cny"),
            Type.Literal("welcome_8_cny"),
            Type.Literal("welcome_10_cny"),
            Type.Literal("welcome_budget_10_cny"),
            Type.Literal("welcome_budget_5_cny"),
            Type.Literal("service_failure"),
            Type.Literal("usage_adjustment"),
          ]),
        },
        { additionalProperties: false },
      ),
      { maxItems: 50 },
    ),
    has_more: Type.Boolean(),
    welcome_grant: Type.Optional(
      Type.Object(
        {
          operation_ref: Type.String({ minLength: 16, maxLength: 80 }),
          outcome: Type.Literal("budget_exhausted"),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type CreditOperatorResult = Static<typeof CreditOperatorResultSchema>;
