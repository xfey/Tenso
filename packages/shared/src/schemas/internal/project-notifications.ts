import { Type, type Static } from "@sinclair/typebox";
import { ProjectNotificationSchema } from "../api/account-notifications.js";
import { ResultDownloadControlBodySchema } from "./result-downloads.js";
const proof = ResultDownloadControlBodySchema.properties;
export const ProjectNotificationsBodySchema = Type.Object(
  {
    project_identity: proof.project_identity,
    relay_project_ref: proof.relay_project_ref,
    host_connection_ref: proof.host_connection_ref,
    host_auth: proof.host_auth,
    notifications: Type.Array(ProjectNotificationSchema, { minItems: 1, maxItems: 10 }),
  },
  { additionalProperties: false },
);
export type ProjectNotificationsBody = Static<typeof ProjectNotificationsBodySchema>;
