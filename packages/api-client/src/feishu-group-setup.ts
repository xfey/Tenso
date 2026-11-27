import { Value } from "@sinclair/typebox/value";
import type { TSchema } from "@sinclair/typebox";
import {
  FeishuGroupSetupSchema,
  FeishuGroupSetupStartSchema,
  FeishuConnectionBootstrapSchema,
  type FeishuGroupSetup,
  type FeishuGroupSetupStart,
  type FeishuConnectionBootstrap,
  type FeishuGroupSetupRequest,
} from "@tutti/shared/schemas/api";
import { requestJson, type ApiClientTransport } from "./http.js";
export function createFeishuGroupSetupClient(transport: ApiClientTransport) {
  async function call<T>(
    path: string,
    schema: TSchema,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const value = await requestJson<T>(transport, path, {
      ...(body === undefined ? {} : { method: "POST" as const, body }),
      ...(signal ? { signal } : {}),
    });
    if (!Value.Check(schema, value)) throw new Error("Feishu setup response is unavailable");
    return value;
  }
  return {
    start: (project: string) =>
      call<FeishuGroupSetupStart>(
        `/api/v1/projects/${encodeURIComponent(project)}/feishu-group-setup`,
        FeishuGroupSetupStartSchema,
        {},
      ),
    status: (project: string, signal?: AbortSignal) =>
      call<FeishuGroupSetup>(
        `/api/v1/projects/${encodeURIComponent(project)}/feishu-group-setup`,
        FeishuGroupSetupSchema,
        undefined,
        signal,
      ),
    bootstrap: (token: string) =>
      call<FeishuConnectionBootstrap>(
        "/api/v1/platform-sessions/feishu/group-setup/bootstrap",
        FeishuConnectionBootstrapSchema,
        { token },
      ),
    action: (
      action: "read" | "authorize" | "confirm",
      body: FeishuGroupSetupRequest,
      signal?: AbortSignal,
    ) =>
      call<FeishuGroupSetup>(
        `/api/v1/platform-sessions/feishu/group-setup/${action}`,
        FeishuGroupSetupSchema,
        body,
        signal,
      ),
  };
}
