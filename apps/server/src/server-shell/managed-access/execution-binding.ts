import type {
  OpenAiCredentialLease,
  OpenAiExecutionConfig,
} from "../../providers/openai/execution-access.js";
import { ManagedLocalStateError } from "./private-store.js";
import type { NativeManagedRuntime } from "./runtime.js";
import type { ModelSessionOwner } from "./runtime-records.js";

export type ManagedExecutionRuntime = Pick<NativeManagedRuntime, "selection" | "run">;

export async function bindManagedExecution(
  runtime: ManagedExecutionRuntime,
  owner: ModelSessionOwner,
): Promise<{ config: OpenAiExecutionConfig; credentialLease: OpenAiCredentialLease }> {
  // This happens before provider factories open any durable Thread. Retaining
  // this selection through retries forbids silent route/model replacement.
  const selected = await runtime.selection(owner);
  const config: OpenAiExecutionConfig = {
    default_model: selected.provider.model,
    api_base_url: selected.provider.base_url,
  };
  return {
    config,
    credentialLease: (durationMs, invoke) =>
      runtime.run(owner, Math.ceil(durationMs / 1000), async (access) => {
        if (
          access.session_ref !== selected.session_ref ||
          access.route_ref !== selected.route_ref ||
          access.provider.model !== selected.provider.model ||
          access.provider.base_url !== selected.provider.base_url
        )
          throw new ManagedLocalStateError("managed_route_changed");
        return invoke(access.provider.api_key);
      }),
  };
}
