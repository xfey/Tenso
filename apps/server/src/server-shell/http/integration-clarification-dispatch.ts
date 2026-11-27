import type { RelayHostTunnelRequest, RelayHostTunnelResponse } from "@tutti/relay-client";
import {
  INTEGRATION_CLARIFICATION_TUNNEL_PATH,
  isTrustedClarificationCommand,
  type IntegrationClarificationResponse,
  type TrustedClarificationCommand,
} from "@tutti/shared/schemas/internal";

export function dispatchIntegrationClarification(
  options: {
    integrationClarification?: (
      command: TrustedClarificationCommand,
    ) => IntegrationClarificationResponse;
  },
  request: RelayHostTunnelRequest,
): RelayHostTunnelResponse {
  const finish = (body: IntegrationClarificationResponse): RelayHostTunnelResponse => ({
    request_id: request.request_id,
    status_code: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body_base64: Buffer.from(JSON.stringify(body), "utf8").toString("base64"),
  });
  const invalid = (reason_code: string) =>
    finish({ protocol_version: 1, disposition: { kind: "invalid", reason_code } });
  if (
    request.method !== "POST" ||
    request.path !== INTEGRATION_CLARIFICATION_TUNNEL_PATH ||
    !("integration_delivery" in request.metadata)
  )
    return invalid("internal_route_invalid");
  let command: unknown;
  try {
    command = JSON.parse(Buffer.from(request.body_base64 ?? "", "base64").toString("utf8"));
  } catch {
    return invalid("trusted_command_invalid");
  }
  if (!isTrustedClarificationCommand(command)) return invalid("trusted_command_invalid");
  const metadata = request.metadata.integration_delivery;
  if (
    !("operation_ref" in metadata) ||
    command.operation_ref !== metadata.operation_ref ||
    command.binding_ref !== metadata.binding_ref ||
    command.relay_project_ref !== metadata.relay_project_ref ||
    command.actor.verified_at !== metadata.verified_at ||
    command.conversation.installation.platform !== metadata.installation.platform ||
    command.conversation.installation.installation_ref !== metadata.installation.installation_ref
  )
    return invalid("trusted_metadata_mismatch");
  if (options.integrationClarification === undefined)
    return finish({
      protocol_version: 1,
      disposition: {
        kind: "unavailable",
        retryable: true,
        reason_code: "integration_clarification_unsupported",
      },
    });
  return finish(options.integrationClarification(command));
}
