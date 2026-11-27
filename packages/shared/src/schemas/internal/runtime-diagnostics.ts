import { Type, type Static } from "@sinclair/typebox";
import { ProcedureFailureDiagnosticsSchema } from "../api/operation-status.js";
import { EventRefSchema, IsoDateTimeStringSchema } from "../domain/index.js";
import { ResultDownloadControlBodySchema } from "./result-downloads.js";

const token = Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_.-]{0,95}$" });
export const RuntimeDiagnosticSchema = Type.Object(
  {
    diagnostic_ref: EventRefSchema,
    occurred_at: IsoDateTimeStringSchema,
    component: Type.Union(
      ["control-plane", "run-pipeline", "chat-assistant", "platform-outbound"].map((v) =>
        Type.Literal(v),
      ),
    ),
    stage: Type.Optional(token),
    source_ref: Type.Optional(
      Type.String({ pattern: "^(?:wf|act|evt|msg|run_result|inv|task)_[0-9A-HJKMNP-TV-Z]{26}$" }),
    ),
    facts: ProcedureFailureDiagnosticsSchema,
  },
  { additionalProperties: false },
);
export type RuntimeDiagnostic = Static<typeof RuntimeDiagnosticSchema>;
const proof = ResultDownloadControlBodySchema.properties;
export const RuntimeDiagnosticsBodySchema = Type.Object(
  {
    project_identity: proof.project_identity,
    relay_project_ref: proof.relay_project_ref,
    host_connection_ref: proof.host_connection_ref,
    host_auth: proof.host_auth,
    reports: Type.Array(RuntimeDiagnosticSchema, { minItems: 1, maxItems: 10 }),
  },
  { additionalProperties: false },
);
export type RuntimeDiagnosticsBody = Static<typeof RuntimeDiagnosticsBodySchema>;
export const RuntimeDiagnosticsResponseSchema = Type.Object(
  {
    accepted: Type.Array(EventRefSchema, { maxItems: 10 }),
  },
  { additionalProperties: false },
);
