import { Type, type Static } from "@sinclair/typebox";
import { ID_PREFIXES, ULID_BODY_PATTERN } from "../../ids/index.js";
import { CREDIT_PRICING_VERSION } from "../../utils/credit-pricing.js";
import {
  RelayProjectRefSchema,
  RelayAccountSessionRefSchema,
  IsoDateTimeStringSchema,
} from "../domain/index.js";

const ref = (prefix: string) => Type.String({ pattern: `^${prefix}${ULID_BODY_PATTERN}$` });
const timestamp = Type.String({ maxLength: 30 });
const microcredits = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const ManagedCreditSummarySchema = Type.Object(
  {
    pricing_version: Type.Literal(CREDIT_PRICING_VERSION),
    funding: Type.Union([Type.Literal("trial"), Type.Literal("purchase"), Type.Literal("mixed"), Type.Literal("none")]),
    remaining_microcredits: Type.Integer({
      minimum: -Number.MAX_SAFE_INTEGER,
      maximum: Number.MAX_SAFE_INTEGER,
    }),
    used_microcredits: microcredits,
    recent: Type.Array(
      Type.Object(
        {
          entry_ref: Type.String({ pattern: "^cu_[a-f0-9]{32}$" }),
          occurred_at: IsoDateTimeStringSchema,
          project_ref: Type.Union([RelayProjectRefSchema, Type.Null()]),
          model: Type.Union([
            Type.Literal("deepseek-v4-flash"),
            Type.Literal("deepseek-v4-1-flash"),
          ]),
          microcredits,
        },
        { additionalProperties: false },
      ),
      { maxItems: 50 },
    ),
    has_more: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type ManagedCreditSummary = Static<typeof ManagedCreditSummarySchema>;
export const ManagedAccountUsageSchema = Type.Union([
  Type.Object(
    { state: Type.Literal("not_initialized"), unit: Type.Literal("newapi_quota") },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      state: Type.Literal("ready"),
      unit: Type.Literal("newapi_quota"),
      remaining: Type.Integer(),
      used: Type.Integer({ minimum: 0 }),
      request_count: Type.Integer({ minimum: 0 }),
      credits: Type.Optional(ManagedCreditSummarySchema),
    },
    { additionalProperties: false },
  ),
]);
export type ManagedAccountUsage = Static<typeof ManagedAccountUsageSchema>;

export const ManagedAccountOverviewSchema = Type.Object(
  {
    delegations: Type.Array(
      Type.Object(
        {
          delegation_ref: ref(ID_PREFIXES.hostDelegation),
          grant_ref: ref(ID_PREFIXES.projectModelGrant),
          installation_ref: ref(ID_PREFIXES.hostInstallation),
          relay_project_ref: RelayProjectRefSchema,
          project_name: Type.String(),
          surface: Type.Union([Type.Literal("standalone"), Type.Literal("feishu")]),
          created_at: timestamp,
          state: Type.Union([Type.Literal("active"), Type.Literal("revoked")]),
          downstream_keys: Type.Union([
            Type.Literal("not_requested"),
            Type.Literal("pending"),
            Type.Literal("confirmed"),
          ]),
        },
        { additionalProperties: false },
      ),
      { maxItems: 100 },
    ),
    sessions: Type.Array(
      Type.Object(
        {
          session_ref: RelayAccountSessionRefSchema,
          current: Type.Boolean(),
          created_at: timestamp,
          expires_at: timestamp,
        },
        { additionalProperties: false },
      ),
      { maxItems: 50 },
    ),
    truncated: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type ManagedAccountOverview = Static<typeof ManagedAccountOverviewSchema>;
