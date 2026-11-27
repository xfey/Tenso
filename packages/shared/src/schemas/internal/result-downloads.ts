import { Type, type Static } from "@sinclair/typebox";
import type { ProjectId, RelayProjectRef, HostConnectionRef } from "../../ids/index.js";
import { Value } from "@sinclair/typebox/value";
import {
  ProjectIdSchema,
  RelayProjectRefSchema,
  HostConnectionRefSchema,
  IsoDateTimeStringSchema,
} from "../domain/index.js";
import { RESULT_DOWNLOAD_MAX_BYTES } from "../api/completed-results.js";

export const ResultDownloadDescriptorSchema = Type.Object(
  {
    blob_oid: Type.String({ pattern: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$" }),
    size_bytes: Type.Integer({ minimum: 0, maximum: RESULT_DOWNLOAD_MAX_BYTES }),
    file_name: Type.String({
      minLength: 1,
      maxLength: 1024,
      pattern: "^[^\\x00-\\x1f\\x7f/\\\\]+$",
    }),
  },
  { additionalProperties: false },
);
export const ResultDownloadControlBodySchema = Type.Object(
  {
    project_identity: Type.Object(
      { source: Type.Literal("git_config"), project_id: ProjectIdSchema },
      { additionalProperties: false },
    ),
    relay_project_ref: RelayProjectRefSchema,
    host_connection_ref: HostConnectionRefSchema,
    host_auth: Type.Object(
      {
        kind: Type.Literal("host_registration_secret_v1"),
        secret: Type.String({ minLength: 1, maxLength: 1024 }),
      },
      { additionalProperties: false },
    ),
    file: ResultDownloadDescriptorSchema,
  },
  { additionalProperties: false },
);
export const ResultDownloadControlResponseSchema = Type.Union([
  Type.Object(
    {
      status: Type.Literal("ready"),
      url: Type.String({ maxLength: 16384 }),
      expires_at: IsoDateTimeStringSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Literal("upload"),
      url: Type.String({ maxLength: 16384 }),
      headers: Type.Record(Type.String(), Type.String()),
    },
    { additionalProperties: false },
  ),
]);
export type ResultDownloadDescriptor = Static<typeof ResultDownloadDescriptorSchema>;
export type ResultDownloadControlBody = Omit<
  Static<typeof ResultDownloadControlBodySchema>,
  "project_identity" | "relay_project_ref" | "host_connection_ref"
> & {
  project_identity: { source: "git_config"; project_id: ProjectId };
  relay_project_ref: RelayProjectRef;
  host_connection_ref: HostConnectionRef;
};
export type ResultDownloadControlResponse = Static<typeof ResultDownloadControlResponseSchema>;
export function isResultDownloadControlResponse(
  value: unknown,
): value is ResultDownloadControlResponse {
  return Value.Check(ResultDownloadControlResponseSchema, value);
}
