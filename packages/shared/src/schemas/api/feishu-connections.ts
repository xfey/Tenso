import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { RelayProjectRef } from "../../ids/index.js";
import { RelayProjectRefSchema, IsoDateTimeStringSchema } from "../domain/index.js";

/** Only form input accepts a bare code. Ordinary chat keeps the explicit command. */
export function parseFeishuConnectionInput(value: string): string | null {
  if (value.length > 256) return null;
  const match = /^(?:\/tenso[ \t]+connect[ \t]+)?([A-Z2-7]{20})$/iu.exec(value.trim());
  return match?.[1]?.toUpperCase() ?? null;
}

export const FeishuConnectionEntryRefSchema = Type.String({ pattern: "^fe_entry_[a-f0-9]{32}$" });
export const FeishuConnectionResolveBodySchema = Type.Object(
  { entry_ref: FeishuConnectionEntryRefSchema },
  { additionalProperties: false },
);
export const FeishuConnectionProjectionSchema = Type.Union([
  Type.Object({ kind: Type.Literal("unbound") }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal("bound"), relay_project_ref: RelayProjectRefSchema },
    { additionalProperties: false },
  ),
]);
export const FeishuConnectionBootstrapSchema = Type.Object(
  {
    app_id: Type.String({ minLength: 1, maxLength: 128 }),
    state: Type.String({ minLength: 32, maxLength: 128 }),
    expires_at: IsoDateTimeStringSchema,
  },
  { additionalProperties: false },
);
export const FeishuConnectionSubmitBodySchema = Type.Object(
  {
    entry_ref: FeishuConnectionEntryRefSchema,
    state: Type.String({ minLength: 32, maxLength: 128 }),
    authorization_code: Type.String({
      minLength: 1,
      maxLength: 2048,
      pattern: "^[^\\u0000-\\u001f\\u007f]+$",
    }),
    input: Type.String({ minLength: 1, maxLength: 256 }),
  },
  { additionalProperties: false },
);
export type FeishuConnectionProjection =
  | { kind: "unbound" }
  | { kind: "bound"; relay_project_ref: RelayProjectRef };
export type FeishuConnectionBootstrap = Static<typeof FeishuConnectionBootstrapSchema>;
export type FeishuConnectionSubmitBody = Static<typeof FeishuConnectionSubmitBodySchema>;
export function isFeishuConnectionProjection(value: unknown): value is FeishuConnectionProjection {
  return Value.Check(FeishuConnectionProjectionSchema, value);
}
export function isFeishuConnectionBootstrap(value: unknown): value is FeishuConnectionBootstrap {
  return (
    Value.Check(FeishuConnectionBootstrapSchema, value) &&
    Number.isFinite(Date.parse(value.expires_at))
  );
}
