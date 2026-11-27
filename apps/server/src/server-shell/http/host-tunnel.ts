import { Value } from "@sinclair/typebox/value";
import {
  COLLABORATION_LIFECYCLE_TUNNEL_PATH,
  CollaborationLifecycleCommandSchema,
  type CollaborationLifecycleCommand,
  type CollaborationLifecycleResponse,
} from "@tutti/shared/schemas/internal";
import type { FastifyInstance } from "fastify";
import type { InjectOptions } from "light-my-request";

import type {
  RelayHostTunnelRequest,
  RelayHostTunnelRequestHandler,
  RelayHostTunnelResponse,
  RelayHostTunnelStreamRequestHandler,
  RelayHostTunnelStreamSink,
  RelayTunnelHeaders,
} from "@tutti/relay-client";
import type {
  IntegrationApprovalDecisionDisposition,
  IntegrationClarificationResponse,
  TrustedClarificationCommand,
  IntegrationApprovalDecisionDeliveryResponse,
  IntegrationConversationSourceDeliveryResponse,
  IntegrationDeliveryDisposition,
  IntegrationManagedReferenceDeliveryResponse,
  IntegrationManagedReferenceDisposition,
  TrustedApprovalDecisionCommand,
  TrustedConversationSourceIngestionCommand,
  TrustedManagedReferenceIngestionCommand,
  TrustedReferenceAttachmentIngestionCommand,
} from "@tutti/shared/schemas/internal";
import type { ProjectSurface } from "@tutti/shared/domain";
import { dispatchIntegrationClarification } from "./integration-clarification-dispatch.js";
import {
  INTEGRATION_APPROVAL_DECISION_TUNNEL_PATH,
  INTEGRATION_CLARIFICATION_TUNNEL_PATH,
  INTEGRATION_MANAGED_REFERENCE_TUNNEL_PATH,
  INTEGRATION_REFERENCE_ATTACHMENT_TUNNEL_PATH,
  isTrustedApprovalDecisionCommand,
  isTrustedConversationSourceIngestionCommand,
  isTrustedManagedReferenceIngestionCommand,
  isTrustedReferenceAttachmentIngestionCommand,
} from "@tutti/shared/schemas/internal";

import {
  TRUSTED_INTEGRATION_INGESTION_PATH,
  TRUSTED_INTEGRATION_REFERENCE_ATTACHMENT_PATH,
} from "../../collaboration-ingestion/index.js";

import {
  TRUSTED_RELAY_METADATA_REQUEST_HEADER,
  type TrustedRelaySessionMetadataStore,
} from "../session/relay-session-context.js";

export type HostProjectApiTunnelDispatchOptions = {
  collaborationLifecycle?: (
    command: CollaborationLifecycleCommand,
  ) => CollaborationLifecycleResponse;
  beginIntegrationMutation?: (binding: string, version: number) => () => void;
  app: FastifyInstance;
  projectSurface?: ProjectSurface;
  trustedMetadataStore: TrustedRelaySessionMetadataStore;
  integrationClarification?: (
    command: TrustedClarificationCommand,
  ) => IntegrationClarificationResponse;
  integrationDelivery?: (
    command: TrustedConversationSourceIngestionCommand,
  ) => IntegrationDeliveryDisposition;
  integrationApprovalDecision?: (
    command: TrustedApprovalDecisionCommand,
  ) => IntegrationApprovalDecisionDisposition;
  integrationReferenceAttachment?: (
    command: TrustedReferenceAttachmentIngestionCommand,
  ) => Promise<IntegrationDeliveryDisposition>;
  integrationManagedReference?: (
    command: TrustedManagedReferenceIngestionCommand,
  ) => Promise<IntegrationManagedReferenceDisposition>;
};

export type HostProjectApiTunnelStreamDispatchOptions = {
  baseUrl: string;
  projectSurface?: ProjectSurface;
  trustedMetadataStore: TrustedRelaySessionMetadataStore;
  fetch?: typeof fetch;
};

function browserMetadataMatchesSurface(
  projectSurface: ProjectSurface,
  request: RelayHostTunnelRequest,
): boolean {
  return projectSurface === "standalone"
    ? "relay_session_context" in request.metadata
    : "feishu_platform_session_context" in request.metadata;
}

function forbiddenBrowserResponse(requestId: string): RelayHostTunnelResponse {
  return {
    request_id: requestId,
    status_code: 403,
    headers: { "content-type": "application/json; charset=utf-8" },
    body_base64: Buffer.from(
      JSON.stringify({
        error: {
          code: "forbidden",
          message: "Project surface does not allow this session",
          retryable: false,
        },
      }),
      "utf8",
    ).toString("base64"),
  };
}

function decodeRequestBody(bodyBase64: string | undefined): Buffer | undefined {
  if (bodyBase64 === undefined) {
    return undefined;
  }

  return Buffer.from(bodyBase64, "base64");
}

function integrationResponse(
  requestId: string,
  disposition: IntegrationDeliveryDisposition,
): RelayHostTunnelResponse {
  const body: IntegrationConversationSourceDeliveryResponse = {
    protocol_version: 1,
    disposition,
  };
  return {
    request_id: requestId,
    status_code: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body_base64: Buffer.from(JSON.stringify(body), "utf8").toString("base64"),
  };
}

function integrationApprovalResponse(
  requestId: string,
  disposition: IntegrationApprovalDecisionDisposition,
): RelayHostTunnelResponse {
  const body: IntegrationApprovalDecisionDeliveryResponse = {
    protocol_version: 1,
    disposition,
  };
  return {
    request_id: requestId,
    status_code: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body_base64: Buffer.from(JSON.stringify(body), "utf8").toString("base64"),
  };
}

function integrationManagedReferenceResponse(
  requestId: string,
  disposition: IntegrationManagedReferenceDisposition,
): RelayHostTunnelResponse {
  const body: IntegrationManagedReferenceDeliveryResponse = {
    protocol_version: 1,
    disposition,
  };
  return {
    request_id: requestId,
    status_code: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body_base64: Buffer.from(JSON.stringify(body), "utf8").toString("base64"),
  };
}

function sameInstallation(
  left: { platform: string; installation_ref: string },
  right: { platform: string; installation_ref: string },
): boolean {
  return left.platform === right.platform && left.installation_ref === right.installation_ref;
}

async function dispatchIntegrationDelivery(
  options: HostProjectApiTunnelDispatchOptions,
  request: RelayHostTunnelRequest,
): Promise<RelayHostTunnelResponse> {
  if (request.path === COLLABORATION_LIFECYCLE_TUNNEL_PATH)
    return dispatchIntegrationDeliveryImpl(options, request);
  let finish: (() => void) | undefined;
  try {
    if (!("integration_delivery" in request.metadata))
      return forbiddenBrowserResponse(request.request_id);
    const meta = request.metadata.integration_delivery;
    finish = options.beginIntegrationMutation?.(meta.binding_ref, meta.lifecycle_version ?? 1);
    return await dispatchIntegrationDeliveryImpl(options, request);
  } catch (error) {
    if (error instanceof Error && error.message === "collaboration_paused")
      return integrationResponse(request.request_id, {
        kind: "host_unavailable",
        retryable: true,
        reason_code: "collaboration_paused",
      });
    throw error;
  } finally {
    finish?.();
  }
}

function dispatchIntegrationDeliveryImpl(
  options: HostProjectApiTunnelDispatchOptions,
  request: RelayHostTunnelRequest,
): ReturnType<RelayHostTunnelRequestHandler> {
  if ((options.projectSurface ?? "standalone") !== "feishu") {
    return Promise.resolve(
      integrationResponse(request.request_id, {
        kind: "unsupported",
        reason_code: "project_surface_mismatch",
      }),
    );
  }
  if (!("integration_delivery" in request.metadata)) {
    throw new TypeError("Integration delivery metadata is required");
  }
  if (request.path === COLLABORATION_LIFECYCLE_TUNNEL_PATH) {
    let command: unknown;
    try {
      command = JSON.parse(decodeRequestBody(request.body_base64)?.toString("utf8") ?? "null");
    } catch {
      command = null;
    }
    const metadata = request.metadata.integration_delivery;
    if (
      request.method !== "POST" ||
      !Value.Check(CollaborationLifecycleCommandSchema, command) ||
      !("operation_ref" in metadata) ||
      metadata.operation_ref !== command.operation_ref ||
      metadata.binding_ref !== command.binding_ref
    )
      return Promise.resolve(forbiddenBrowserResponse(request.request_id));
    const result = options.collaborationLifecycle?.(command) ?? {
      kind: "unsupported",
      lifecycle_version: 0,
      connection_state: "disabled",
      tasks_paused: true,
    };
    return Promise.resolve({
      request_id: request.request_id,
      status_code: 200,
      headers: { "content-type": "application/json" },
      body_base64: Buffer.from(JSON.stringify(result)).toString("base64"),
    });
  }
  if (request.path === INTEGRATION_APPROVAL_DECISION_TUNNEL_PATH) {
    return dispatchIntegrationApprovalDecision(options, request);
  }
  if (request.path === INTEGRATION_CLARIFICATION_TUNNEL_PATH)
    return Promise.resolve(dispatchIntegrationClarification(options, request));
  if (request.path === INTEGRATION_REFERENCE_ATTACHMENT_TUNNEL_PATH) {
    return dispatchIntegrationReferenceAttachment(options, request);
  }
  if (request.path === INTEGRATION_MANAGED_REFERENCE_TUNNEL_PATH) {
    return dispatchIntegrationManagedReference(options, request);
  }
  if (
    request.method.toUpperCase() !== "POST" ||
    request.path !== TRUSTED_INTEGRATION_INGESTION_PATH
  ) {
    return Promise.resolve(
      integrationResponse(request.request_id, {
        kind: "invalid",
        reason_code: "internal_route_invalid",
      }),
    );
  }
  const payload = decodeRequestBody(request.body_base64);
  let command: unknown;
  try {
    command = payload === undefined ? undefined : (JSON.parse(payload.toString("utf8")) as unknown);
  } catch {
    command = undefined;
  }
  if (!isTrustedConversationSourceIngestionCommand(command)) {
    return Promise.resolve(
      integrationResponse(request.request_id, {
        kind: "invalid",
        reason_code: "trusted_command_invalid",
      }),
    );
  }
  const metadata = request.metadata.integration_delivery;
  if (
    !("receipt_key" in metadata) ||
    command.relay_project_ref !== metadata.relay_project_ref ||
    command.binding_ref !== metadata.binding_ref ||
    command.receipt.receipt_key !== metadata.receipt_key ||
    command.actor.verified_at !== metadata.verified_at ||
    !sameInstallation(command.receipt.installation, metadata.installation)
  ) {
    return Promise.resolve(
      integrationResponse(request.request_id, {
        kind: "invalid",
        reason_code: "trusted_metadata_mismatch",
      }),
    );
  }
  if (options.integrationDelivery === undefined) {
    return Promise.resolve(
      integrationResponse(request.request_id, {
        kind: "host_incompatible",
        retryable: true,
        reason_code: "integration_source_ingestion_unsupported",
      }),
    );
  }

  return Promise.resolve(
    integrationResponse(request.request_id, options.integrationDelivery(command)),
  );
}

async function dispatchIntegrationReferenceAttachment(
  options: HostProjectApiTunnelDispatchOptions,
  request: RelayHostTunnelRequest,
): ReturnType<RelayHostTunnelRequestHandler> {
  if (!("integration_delivery" in request.metadata)) {
    throw new TypeError("Integration delivery metadata is required");
  }
  if (
    request.method.toUpperCase() !== "POST" ||
    request.path !== TRUSTED_INTEGRATION_REFERENCE_ATTACHMENT_PATH
  ) {
    return integrationResponse(request.request_id, {
      kind: "invalid",
      reason_code: "internal_route_invalid",
    });
  }
  const payload = decodeRequestBody(request.body_base64);
  let command: unknown;
  try {
    command = payload === undefined ? undefined : (JSON.parse(payload.toString("utf8")) as unknown);
  } catch {
    command = undefined;
  }
  if (!isTrustedReferenceAttachmentIngestionCommand(command)) {
    return integrationResponse(request.request_id, {
      kind: "invalid",
      reason_code: "trusted_attachment_command_invalid",
    });
  }
  const metadata = request.metadata.integration_delivery;
  if (
    !("receipt_key" in metadata) ||
    command.relay_project_ref !== metadata.relay_project_ref ||
    command.binding_ref !== metadata.binding_ref ||
    command.receipt.receipt_key !== metadata.receipt_key ||
    command.actor.verified_at !== metadata.verified_at ||
    !sameInstallation(command.receipt.installation, metadata.installation)
  ) {
    return integrationResponse(request.request_id, {
      kind: "invalid",
      reason_code: "trusted_metadata_mismatch",
    });
  }
  if (options.integrationReferenceAttachment === undefined) {
    return integrationResponse(request.request_id, {
      kind: "host_incompatible",
      retryable: true,
      reason_code: "integration_attachment_ingestion_unsupported",
    });
  }
  return integrationResponse(
    request.request_id,
    await options.integrationReferenceAttachment(command),
  );
}

async function dispatchIntegrationManagedReference(
  options: HostProjectApiTunnelDispatchOptions,
  request: RelayHostTunnelRequest,
): ReturnType<RelayHostTunnelRequestHandler> {
  if (!("integration_delivery" in request.metadata)) {
    throw new TypeError("Integration delivery metadata is required");
  }
  if (
    request.method.toUpperCase() !== "POST" ||
    request.path !== INTEGRATION_MANAGED_REFERENCE_TUNNEL_PATH
  ) {
    return integrationManagedReferenceResponse(request.request_id, {
      kind: "invalid",
      reason_code: "internal_route_invalid",
    });
  }
  const payload = decodeRequestBody(request.body_base64);
  let command: unknown;
  try {
    command = payload === undefined ? undefined : (JSON.parse(payload.toString("utf8")) as unknown);
  } catch {
    command = undefined;
  }
  if (!isTrustedManagedReferenceIngestionCommand(command)) {
    return integrationManagedReferenceResponse(request.request_id, {
      kind: "invalid",
      reason_code: "trusted_managed_reference_command_invalid",
    });
  }
  const metadata = request.metadata.integration_delivery;
  if (
    !("operation_ref" in metadata) ||
    command.relay_project_ref !== metadata.relay_project_ref ||
    command.binding_ref !== metadata.binding_ref ||
    command.operation_ref !== metadata.operation_ref ||
    command.actor.verified_at !== metadata.verified_at ||
    !sameInstallation(command.source.installation, metadata.installation)
  ) {
    return integrationManagedReferenceResponse(request.request_id, {
      kind: "invalid",
      reason_code: "trusted_metadata_mismatch",
    });
  }
  if (options.integrationManagedReference === undefined) {
    return integrationManagedReferenceResponse(request.request_id, {
      kind: "host_incompatible",
      retryable: true,
      reason_code: "integration_managed_reference_ingestion_unsupported",
    });
  }
  return integrationManagedReferenceResponse(
    request.request_id,
    await options.integrationManagedReference(command),
  );
}

function dispatchIntegrationApprovalDecision(
  options: HostProjectApiTunnelDispatchOptions,
  request: RelayHostTunnelRequest,
): ReturnType<RelayHostTunnelRequestHandler> {
  if (!("integration_delivery" in request.metadata)) {
    throw new TypeError("Integration delivery metadata is required");
  }
  if (request.method.toUpperCase() !== "POST") {
    return Promise.resolve(
      integrationApprovalResponse(request.request_id, {
        kind: "invalid",
        reason_code: "internal_route_invalid",
      }),
    );
  }
  const payload = decodeRequestBody(request.body_base64);
  let command: unknown;
  try {
    command = payload === undefined ? undefined : (JSON.parse(payload.toString("utf8")) as unknown);
  } catch {
    command = undefined;
  }
  if (!isTrustedApprovalDecisionCommand(command)) {
    return Promise.resolve(
      integrationApprovalResponse(request.request_id, {
        kind: "invalid",
        reason_code: "trusted_command_invalid",
      }),
    );
  }
  const metadata = request.metadata.integration_delivery;
  if (
    !("receipt_key" in metadata) ||
    command.relay_project_ref !== metadata.relay_project_ref ||
    command.binding_ref !== metadata.binding_ref ||
    command.receipt.receipt_key !== metadata.receipt_key ||
    command.actor.verified_at !== metadata.verified_at ||
    !sameInstallation(command.receipt.installation, metadata.installation)
  ) {
    return Promise.resolve(
      integrationApprovalResponse(request.request_id, {
        kind: "invalid",
        reason_code: "trusted_metadata_mismatch",
      }),
    );
  }
  if (options.integrationApprovalDecision === undefined) {
    return Promise.resolve(
      integrationApprovalResponse(request.request_id, {
        kind: "host_incompatible",
        retryable: true,
        reason_code: "integration_approval_decision_unsupported",
      }),
    );
  }
  return Promise.resolve(
    integrationApprovalResponse(request.request_id, options.integrationApprovalDecision(command)),
  );
}

function injectHeaders(request: RelayHostTunnelRequest): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.toLowerCase() === TRUSTED_RELAY_METADATA_REQUEST_HEADER) {
      continue;
    }

    headers[name] = typeof value === "string" ? value : Array.from(value);
  }

  return headers;
}

function responseHeaders(
  headers: Record<string, number | string | readonly string[] | undefined>,
): RelayTunnelHeaders {
  const relayHeaders: RelayTunnelHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }

    relayHeaders[name] = typeof value === "number" ? String(value) : value;
  }

  return relayHeaders;
}

function responseBodyBuffer(response: { body: string; rawPayload?: unknown }): Buffer {
  const rawPayload = response.rawPayload;
  if (Buffer.isBuffer(rawPayload)) {
    return rawPayload;
  }
  if (rawPayload instanceof Uint8Array) {
    return Buffer.from(rawPayload);
  }
  if (rawPayload instanceof ArrayBuffer) {
    return Buffer.from(rawPayload);
  }

  return Buffer.from(response.body, "utf8");
}

function fetchResponseHeaders(headers: Headers): RelayTunnelHeaders {
  const relayHeaders: RelayTunnelHeaders = {};
  headers.forEach((value, name) => {
    relayHeaders[name] = value;
  });

  return relayHeaders;
}

function fetchRequestHeaders(headers: Record<string, string | string[]>): Record<string, string> {
  const fetchHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    fetchHeaders[name] = typeof value === "string" ? value : value.join(", ");
  }

  return fetchHeaders;
}

function toInjectMethod(method: string): NonNullable<InjectOptions["method"]> {
  const normalized = method.toUpperCase();
  switch (normalized) {
    case "DELETE":
    case "GET":
    case "HEAD":
    case "PATCH":
    case "POST":
    case "PUT":
    case "OPTIONS":
      return normalized;
    default:
      return "TRACE" as NonNullable<InjectOptions["method"]>;
  }
}

export function createHostProjectApiTunnelRequestHandler(
  options: HostProjectApiTunnelDispatchOptions,
): RelayHostTunnelRequestHandler {
  return async (request) => {
    if ("integration_delivery" in request.metadata) {
      return dispatchIntegrationDelivery(options, request);
    }
    if (!browserMetadataMatchesSurface(options.projectSurface ?? "standalone", request)) {
      return forbiddenBrowserResponse(request.request_id);
    }
    const headers = injectHeaders(request);
    headers[TRUSTED_RELAY_METADATA_REQUEST_HEADER] = options.trustedMetadataStore.stage(
      request.metadata,
    );
    const payload = decodeRequestBody(request.body_base64);
    const injectOptions: InjectOptions = {
      method: toInjectMethod(request.method),
      url: request.path,
      headers,
    };
    if (payload !== undefined) {
      injectOptions.payload = payload;
    }

    const response = await options.app.inject(injectOptions);
    const responsePayload = responseBodyBuffer(response);

    const tunnelResponse = {
      request_id: request.request_id,
      status_code: response.statusCode,
      headers: responseHeaders(response.headers),
    };
    if (responsePayload.length === 0) {
      return tunnelResponse;
    }

    return {
      ...tunnelResponse,
      body_base64: responsePayload.toString("base64"),
    };
  };
}

async function writeFetchBodyToStreamSink(
  response: Response,
  sink: RelayHostTunnelStreamSink,
): Promise<void> {
  if (response.body === null) {
    sink.end();
    return;
  }

  const reader = response.body.getReader();
  try {
    while (!sink.signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }

      const value: unknown = chunk.value;
      if (value instanceof Uint8Array) {
        sink.write(value);
      } else if (typeof value === "string") {
        sink.write(value);
      } else if (value instanceof ArrayBuffer) {
        sink.write(new Uint8Array(value));
      } else {
        throw new Error("Unsupported fetch stream chunk type");
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!sink.signal.aborted) {
    sink.end();
  }
}

export function createHostProjectApiTunnelStreamRequestHandler(
  options: HostProjectApiTunnelStreamDispatchOptions,
): RelayHostTunnelStreamRequestHandler {
  return async (request, sink) => {
    if ("integration_delivery" in request.metadata) {
      sink.error();
      return;
    }
    if (!browserMetadataMatchesSurface(options.projectSurface ?? "standalone", request)) {
      const response = forbiddenBrowserResponse(request.request_id);
      sink.start({
        status_code: response.status_code,
        ...(response.headers === undefined ? {} : { headers: response.headers }),
      });
      if (response.body_base64 !== undefined) {
        sink.write(Buffer.from(response.body_base64, "base64"));
      }
      sink.end();
      return;
    }
    const headers = injectHeaders(request);
    headers[TRUSTED_RELAY_METADATA_REQUEST_HEADER] = options.trustedMetadataStore.stage(
      request.metadata,
    );
    const payload = decodeRequestBody(request.body_base64);
    const init: RequestInit = {
      method: toInjectMethod(request.method),
      headers: fetchRequestHeaders(headers),
      signal: sink.signal,
    };
    if (payload !== undefined) {
      init.body = payload;
    }

    const response = await (options.fetch ?? fetch)(new URL(request.path, options.baseUrl), init);
    sink.start({
      status_code: response.status,
      headers: fetchResponseHeaders(response.headers),
    });
    await writeFetchBodyToStreamSink(response, sink);
  };
}
