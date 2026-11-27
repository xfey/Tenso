import { Value } from "@sinclair/typebox/value";
import { AccountProjectsSchema, type AccountProjects } from "@tutti/shared/schemas/api";
import { requestJson, type ApiClientTransport } from "./http.js";

export type { AccountProjects } from "@tutti/shared/schemas/api";
export async function readAccountProjects(
  transport: ApiClientTransport,
  signal?: AbortSignal,
): Promise<AccountProjects> {
  const value = await requestJson(transport, "/api/v1/account/projects", {
    ...(signal === undefined ? {} : { signal }),
  });
  if (!Value.Check(AccountProjectsSchema, value)) throw new Error("Project list unavailable.");
  return value;
}
