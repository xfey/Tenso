import { readableActionError } from "../action-errors.js";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  PrepareProjectAuthoritySchema,
  isAuthorityTimestamp,
} from "@tutti/shared/schemas/internal";
import type { ManagedProjectPreparation } from "@tutti/api-client";
import { IdempotencyKeySchema } from "@tutti/shared/schemas/domain";

const EntrySchema = Type.Object(
  {
    version: Type.Literal(2),
    display_name: Type.String({ minLength: 1, maxLength: 80 }),
    preparation: PrepareProjectAuthoritySchema,
  },
  { additionalProperties: false },
);
export type ManagedProjectEntry = Static<typeof EntrySchema>;

export function managedRecoveryRequest(fragment: string): string | null {
  if (!fragment.startsWith("#managed_request=")) return null;
  const value = fragment.slice(17);
  return Value.Check(IdempotencyKeySchema, value) ? value : null;
}

export function parseManagedProjectEntry(fragment: string): ManagedProjectEntry | null {
  if (fragment.length > 8192 || !fragment.startsWith("#trial=")) return null;
  try {
    const entry: unknown = JSON.parse(decodeURIComponent(fragment.slice(7)));
    if (
      !Value.Check(EntrySchema, entry) ||
      !entry.display_name.trim() ||
      entry.preparation.expires_before === undefined ||
      !isAuthorityTimestamp(entry.preparation.expires_before)
    )
      return null;
    return entry;
  } catch {
    return null;
  }
}

function managedRelayOrigin(origin: string): URL {
  const url = new URL(origin);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Managed authorization origin is invalid.");
  return url;
}

export function validateManagedPreparation(prepared: ManagedProjectPreparation): void {
  managedRelayOrigin(prepared.relay_origin);
  if (
    !Value.Check(EntrySchema, {
      version: 2,
      display_name: prepared.draft.display_name,
      preparation: prepared.preparation,
    }) ||
    !prepared.draft.display_name.trim() ||
    prepared.preparation.expires_before === undefined ||
    !isAuthorityTimestamp(prepared.preparation.expires_before)
  )
    throw new Error("Managed authorization entry is invalid.");
}

/** Legacy browser consent entry; new Console setup uses native confirmation. */
export function managedProjectEntryUrl(prepared: ManagedProjectPreparation): string {
  validateManagedPreparation(prepared);
  const url = managedRelayOrigin(prepared.relay_origin);
  url.pathname = "/account/managed-project";
  url.hash = `trial=${encodeURIComponent(
    JSON.stringify({
      version: 2,
      display_name: prepared.draft.display_name,
      preparation: prepared.preparation,
    }),
  )}`;
  return url.toString();
}

export function managedProjectError(error: unknown): string {
  return readableActionError(error, "create");
}
