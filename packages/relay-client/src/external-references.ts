import {
  EXTERNAL_REFERENCE_HOST_PATH,
  isExternalReferenceList,
  isExternalReferenceReadResult,
  type ExternalReferenceHostRequest,
  isReferenceAuthorizationRequired,
  isExternalReferenceDescriptor,
  isReferenceAuthorization,
} from "@tutti/shared/schemas/internal";

export class ExternalReferenceTransportError extends Error {
  constructor(readonly reasonCode: string) {
    super(reasonCode);
    this.name = "ExternalReferenceTransportError";
  }
}

export async function requestExternalReferences(options: {
  relayUrl: string;
  body: ExternalReferenceHostRequest;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}) {
  try {
    const response = await (options.fetchImpl ?? fetch)(
      new URL(EXTERNAL_REFERENCE_HOST_PATH, options.relayUrl),
      {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(options.body),
        signal: AbortSignal.any([
          AbortSignal.timeout(180_000),
          ...(options.signal ? [options.signal] : []),
        ]),
      },
    );
    const reader = response.body?.getReader();
    if (!reader) throw new ExternalReferenceTransportError("reference_transport_invalid_response");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        if (!(next.value instanceof Uint8Array))
          throw new ExternalReferenceTransportError("reference_transport_invalid_response");
        size += next.value.byteLength;
        if (size > 512 * 1024)
          throw new ExternalReferenceTransportError("reference_transport_invalid_response");
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!response.ok) {
      const reason =
        typeof value === "object" && value !== null && "reason_code" in value
          ? value.reason_code
          : null;
      throw new ExternalReferenceTransportError(
        typeof reason === "string" &&
          /^(reference|document_wiki|feishu|attachment)_[a-z_]{1,70}$/u.test(reason)
          ? reason
          : "reference_transport_unavailable",
      );
    }
    if (
      ["read", "resolve"].includes(options.body.action) &&
      isReferenceAuthorizationRequired(value)
    )
      return value;
    if (
      options.body.action === "list"
        ? !isExternalReferenceList(value)
        : options.body.action === "authorization_status"
          ? !isReferenceAuthorization(value)
          : options.body.action === "resolve"
            ? !isExternalReferenceDescriptor(value)
            : !isExternalReferenceReadResult(value)
    )
      throw new ExternalReferenceTransportError("reference_transport_invalid_response");
    return value;
  } catch (error) {
    throw error instanceof ExternalReferenceTransportError
      ? error
      : new ExternalReferenceTransportError("reference_transport_unavailable");
  }
}
